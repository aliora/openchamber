import { describeMode, effortLabel, engineLabel, isRiskyMode } from './composer-words.js';
import { createSessionAttachments } from './session-attachments.js';

const MESSAGE_ID = /^msg_[0-9A-Za-z]{1,64}$/;
const MAX_FILES = 20;
const MAX_QUEUED = 20;
const MAX_REMEMBERED = 500;

/** An error whose words are for the user, shown as they are. */
export const shown = (line) => Object.assign(new Error(line), { isShown: true });
const RISKY_REFUSED = 'Sormadan çalışma yalnız Face ID ile seçilir.';
const STILL_ANSWERING = /still answering/i;
const NOT_SIGNED_IN = /sign in to (?:the(?: active)?|this session's) (.+?) account(?: "([^"]+)")?/i;

/** The phone's words for what a machine says when it turns a choice down. */
export const refusal = (error) => {
  if (STILL_ANSWERING.test(error.message)) return shown('Oturum cevap yazıyor; bitince yeniden dene.');
  const [, engine, account] = NOT_SIGNED_IN.exec(error.message) ?? [];
  if (engine) return shown(`${[engine, account].filter(Boolean).join(' · ')} hesabı oturum açmamış; önce o makinede giriş yap.`);
  return error;
};

/**
 * What the phone sets and sends in a session: model, effort, permission mode, account, attachments and the messages
 * that wait for the turn to end. Everything is kept by the session's own machine, so every window shows the same.
 */
export function createSessionComposer({ hosts, media = null, timers = globalThis }) {
  const attachments = createSessionAttachments({ hosts, media, timers });
  /** Messages already handed over, or on their way: `<host> <session> <message id>` to what became of them. */
  const handed = new Map();

  const controlsOf = async (hostId) => (await hosts.getJson(hostId, '/api/engines/controls')).data ?? [];

  const checkMode = async (hostId, engine, permissionMode, method) => {
    const mode = (await controlsOf(hostId)).find((entry) => entry.engine === engine)?.permissionModes.find(({ id }) => id === permissionMode);
    if (!mode) throw shown('Bu makine o izni tanımıyor.');
    // The phone asks for the face; a client that did not say so gets nothing that works unasked.
    if (isRiskyMode(mode) && method !== 'faceid') throw shown(RISKY_REFUSED);
  };

  /** What a machine offers in a folder: engines with their models, efforts and permission modes. */
  const options = async ({ hostId, sessionId, directory }) => {
    const base = { type: 'session.options', hostId, sessionId, directory };
    const query = directory ? `?directory=${encodeURIComponent(directory)}` : '';
    const [controls, models, readiness] = await Promise.all([
      controlsOf(hostId),
      hosts.getJson(hostId, `/api/model${query}`),
      hosts.getJson(hostId, '/api/engines/readiness').catch(() => ({ data: [] })),
    ]);
    const engines = controls.map(({ engine, providerID, defaultPermissionMode, permissionModes, defaultEffort }) => ({
      id: engine,
      label: engineLabel(engine),
      state: readiness.data?.find((entry) => entry.engine === engine)?.state ?? 'unknown',
      defaultMode: defaultPermissionMode,
      defaultEffort: defaultEffort ?? undefined,
      modes: permissionModes.map((mode) => describeMode(engine, mode)),
      models: (models.data ?? [])
        .filter((model) => model.providerID === providerID)
        .map(({ id, name, variants }) => ({ id, providerID, name: name || id, efforts: (variants ?? []).map((variant) => ({ id: variant.id, label: effortLabel(variant.id) })) })),
    }));
    return { ...base, ok: true, engines };
  };

  /** The accounts of one engine on a machine, and which of them are signed in. */
  const accounts = async ({ hostId, engine }) => {
    const route = `/api/engines/${encodeURIComponent(engine)}/accounts`;
    const { data = [] } = await hosts.getJson(hostId, route);
    const list = await Promise.all(
      data.map(async ({ id, label, isDefault }) => {
        const status = await hosts.getJson(hostId, `${route}/${encodeURIComponent(id)}/auth/status`).catch(() => null);
        return { id, label, isDefault: Boolean(isDefault), isSignedIn: status ? status.loggedIn === true : undefined };
      }),
    );
    return { type: 'session.accounts', hostId, engine, ok: true, accounts: list };
  };

  /** The choices and the waiting messages of a session as its machine has them now. */
  const read = async ({ hostId, sessionId }) => {
    const [session, queue] = await Promise.all([hosts.readSession(hostId, sessionId), hosts.readQueue(hostId, sessionId).catch(() => null)]);
    const controls = (await controlsOf(hostId)).find(({ engine }) => engine === session.engine);
    const mode = controls?.permissionModes.find(({ id }) => id === session.permissionMode);
    const effort = session.effort ?? session.model?.variant ?? controls?.defaultEffort ?? undefined;
    return {
      type: 'session.composer',
      hostId,
      sessionId,
      engine: session.engine,
      model: session.model && { providerID: session.model.providerID, id: session.model.id },
      effort: effort && { id: effort, label: effortLabel(effort) },
      mode: mode && describeMode(session.engine, mode),
      account: session.accountId && { id: session.accountId, label: session.accountLabel ?? session.accountId },
      queue: (queue?.items ?? []).map(({ id, messageId, content, text, attachments: files = [], contextPreview }) => ({
        id,
        messageId,
        text: content || text || contextPreview || '',
        files: files.map(({ filename }) => filename),
        isSending: queue.sendingId === id,
      })),
    };
  };

  const choose = async ({ hostId, sessionId, model, effort, permissionMode, accountId, method }) => {
    try {
      const session = await hosts.readSession(hostId, sessionId);
      if (permissionMode) await checkMode(hostId, session.engine, permissionMode, method);
      const target = model && (await controlsOf(hostId)).find(({ providerID }) => providerID === model.providerID)?.engine;
      if (model && !target) throw shown('Bu makine o modeli tanımıyor.');
      if (model && target !== session.engine) await hosts.setSessionModel(hostId, sessionId, { providerID: model.providerID, id: model.id, variant: effort });
      else if (model || effort || permissionMode) {
        await hosts.patchSession(hostId, sessionId, { model: model && { providerID: model.providerID, id: model.id }, effort, permissionMode });
      }
      if (accountId) await hosts.setSessionAccount(hostId, sessionId, accountId);
      if (!permissionMode) return;
    } catch (error) {
      throw refusal(error);
    }
    if ((await hosts.readSession(hostId, sessionId)).permissionMode !== permissionMode) throw shown('Makine yeni izni almadı; eskisi duruyor.');
  };

  const hasMessage = (hostId, sessionId, messageId) =>
    hosts.getJson(hostId, `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageId)}`).then(
      () => true,
      () => false,
    );

  const handOver = async ({ hostId, sessionId, messageId, text, attachments: mediaIds }, device) => {
    const session = await hosts.readSession(hostId, sessionId);
    const files = await attachments.deliver(hostId, mediaIds);
    const [active, queue] = await Promise.all([
      hosts.getJson(hostId, '/api/session/active'),
      // A machine without a queue takes the message into the running turn, as it always did.
      hosts.readQueue(hostId, sessionId).catch(() => null),
    ]);
    const running = active?.data?.[sessionId];
    const isBusy = Boolean(running) && running.background !== true;
    let result = {};
    if (queue && (isBusy || queue.items.length > 0)) {
      if (!(await hasMessage(hostId, sessionId, messageId))) {
        const isWaiting = queue.items.some((item) => item.messageId === messageId);
        // The machine drops its oldest message to take one more.
        if (!isWaiting && queue.items.length >= MAX_QUEUED) throw shown(`Sırada ${MAX_QUEUED} mesaj var; önce birini sil.`);
        const effort = session.effort ?? session.model.variant;
        await hosts.queueMessage(hostId, sessionId, session.location?.directory ?? session.directory, {
          messageId,
          content: text,
          text,
          attachments: files.map(({ id, uri, name, mime, size }) => ({ id, filename: name, mimeType: mime, size, source: 'local', dataUrl: uri })),
          sendConfig: { providerID: session.model.providerID, modelID: session.model.id, variant: effort },
          origin: { device },
        });
        result = { isQueued: true };
      }
    } else {
      try {
        await hosts.promptSession(hostId, sessionId, { id: messageId, text, files: files.length > 0 ? files.map(({ uri, name }) => ({ uri, name })) : undefined, device });
      } catch (error) {
        if (error.tag !== 'ConflictError') throw refusal(error);
      }
    }
    attachments.forget(hostId, mediaIds);
    return result;
  };

  /** Sends a message, or has it wait on the machine while the session runs. The same id again changes nothing. */
  const send = ({ hostId, sessionId, messageId, text, attachments: ids }, device) => {
    const prompt = String(text ?? '');
    const mediaIds = Array.isArray(ids) ? ids.map(String) : [];
    if (!MESSAGE_ID.test(messageId ?? '') || (!prompt.trim() && mediaIds.length === 0)) return Promise.reject(new Error('mesaj boş ya da kimliksiz'));
    if (mediaIds.length > MAX_FILES) return Promise.reject(shown(`Bir mesaja en çok ${MAX_FILES} dosya eklenir.`));
    const key = `${hostId} ${sessionId} ${messageId}`;
    if (!handed.has(key)) {
      handed.set(key, handOver({ hostId, sessionId, messageId, text: prompt, attachments: mediaIds }, device).catch((error) => {
        handed.delete(key);
        throw error;
      }));
      if (handed.size > MAX_REMEMBERED) handed.delete(handed.keys().next().value);
    }
    return handed.get(key);
  };

  const onQueued = (work) => async ({ hostId, sessionId, itemId }) => {
    try {
      await work(hostId, sessionId, String(itemId ?? ''));
    } catch (error) {
      if (error.status === 404) throw shown('Bu mesaj artık sırada değil.');
      if (error.status === 409) throw shown('Bu mesaj şu an gönderiliyor.');
      throw error;
    }
  };

  return {
    options,
    accounts,
    read,
    choose,
    checkMode,
    send,
    unqueue: onQueued(async (hostId, sessionId, itemId) => {
      // The machine answers the same whether it removed the message or had sent it already.
      const { items } = await hosts.readQueue(hostId, sessionId);
      if (!items.some(({ id }) => id === itemId)) throw Object.assign(new Error('gone'), { status: 404 });
      await hosts.unqueueMessage(hostId, sessionId, itemId);
    }),
    sendNow: onQueued(hosts.sendQueuedNow),
  };
}

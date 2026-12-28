import { describeFailure } from './errors.js';
import { archivableIds, readSessionRecords, subtreeOf } from './session-records.js';
import { stepDetail } from './session-steps.js';
import { readOlder, readTranscript } from './session-transcript.js';

const MAX_LINES = 3;
const MAX_LINE_CHARS = 600;
const GONE_LINE = 'Bu istek başka yerden cevaplanmış ya da süresi dolmuş.';
const MISSING_LINE = 'Bu oturum artık yok.';
const LOST_AFTER_MS = 10_000;
const OLDER_GONE_LINE = 'Eski mesajlar okunamadı. Oturumu kapatıp yeniden aç.';
const STEP_GONE_LINE = 'Bu adım artık okunamıyor.';
const MESSAGE_ID = /^msg_[0-9A-Za-z]{1,64}$/;

const MAX_TITLE_CHARS = 200;

const clipStart = (text) => (text.length > MAX_LINE_CHARS ? `…${text.slice(1 - MAX_LINE_CHARS)}` : text);

// Reads the session's own machine every time, so an answer given elsewhere is never hidden.
export function createSessionPanel({ hosts, rowOf, describe, reply, device, showImage, composer, now = Date.now }) {
  const readPending = async (hostId, row) => {
    const directory = encodeURIComponent(row.directory);
    const [forms, permissions] = await Promise.all([
      hosts.getJson(hostId, `/api/form?directory=${directory}`),
      hosts.getJson(hostId, `/api/permission/request?directory=${directory}`),
    ]);
    const ofSession = ({ sessionID }) => sessionID === row.id;
    const permission = permissions?.data?.find(ofSession);
    if (permission) return { kind: 'permission', id: permission.id, data: permission };
    const form = forms?.data?.find(ofSession);
    return form ? { kind: 'form', id: form.id, data: form } : null;
  };

  const readLines = async (hostId, sessionId) => {
    const { messages = [] } = await hosts.execute(hostId, 'session.messages', { sessionId, role: 'assistant', limit: MAX_LINES }).catch(() => ({}));
    return messages.map(({ text }) => describe.line(text)).filter(Boolean).map(clipStart);
  };

  const failed = (base, error) => {
    const { kind, line } = describeFailure(error.message, { hostLabel: base.hostLabel });
    return { ...base, failed: kind, message: line };
  };

  const labelOf = (hostId) => (hosts.has(hostId) ? hosts.labelOf(hostId) : '');
  const baseOf = ({ hostId, sessionId }) => ({ type: 'session', hostId, sessionId, hostLabel: labelOf(hostId), pending: null, lines: [] });
  /** What a session whose machine does not answer says until it does. */
  const away = (place) => failed(baseOf(place), new Error('unreachable'));
  const findRow = async ({ hostId, sessionId }) => (hosts.has(hostId) ? rowOf(hostId, sessionId) : null);

  const readWith = (readWords) => async ({ hostId, sessionId }) => {
    const base = baseOf({ hostId, sessionId });
    try {
      const row = await findRow({ hostId, sessionId });
      if (!row) return { ...base, failed: 'missing', message: MISSING_LINE };
      const [pending, words] = await Promise.all([readPending(hostId, row), readWords(hostId, sessionId, row)]);
      return { ...base, ...describe.row(row), pending: pending && describe.pending(hostId, sessionId, pending), ...words };
    } catch (error) {
      return failed(base, error);
    }
  };

  const read = readWith(async (hostId, sessionId) => ({ lines: await readLines(hostId, sessionId) }));

  /** The session as a whole chat: both sides' last messages in place of the panel's few lines. */
  const readChat = (place, { live = false } = {}) =>
    readWith(async (hostId, sessionId, { directory, engine, state, outcome, updatedAt }) => {
      // A turn stopped before its first word leaves nothing in the history; only the session's state tells.
      const isStopped = state === 'idle' && (outcome ? outcome === 'interrupted' : now() - updatedAt > LOST_AFTER_MS);
      const { turn, ...chat } = await readTranscript(hosts, hostId, sessionId, describe, engine, { rich: live, isStopped });
      return { project: directory.split(/[\\/]/).filter(Boolean).at(-1) ?? '', ...chat, ...(live && { turn, isStopped }) };
    })(place);

  const readMessage = async ({ hostId, sessionId, messageId }) =>
    (await hosts.getJson(hostId, `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageId)}`)).data;

  /** Answers a question about one message of a session the user may open. */
  const ask = (type, keys, work) => async (message) => {
    const { hostId, sessionId, messageId } = message;
    const base = { type, hostId, sessionId, messageId, ...Object.fromEntries(keys.map((key) => [key, message[key]])) };
    try {
      const row = await findRow(message);
      if (!row) return { ...base, ok: false, message: MISSING_LINE };
      return { ...base, ok: true, ...(await work(message, row)) };
    } catch (error) {
      return { ...base, ok: false, message: error.isShown ? error.message : describeFailure(error.message, { hostLabel: labelOf(hostId) }).line };
    }
  };
  const shown = (line) => Object.assign(new Error(line), { isShown: true });

  /** One page of what a step printed or changed. */
  const readStep = ask('session.step', ['stepId', 'part', 'file', 'from'], async (message) => {
    const item = (await readMessage(message))?.content?.find(({ type, id }) => type === 'tool' && id === message.stepId);
    const detail = item && stepDetail(item, message, describe.prompt);
    if (!detail) throw shown(STEP_GONE_LINE);
    return detail;
  });

  /** The messages before the ones the phone has, as many at a time as a session opens with. */
  const readBefore = ask('session.older', ['from'], ({ hostId, sessionId, from }, { engine }) =>
    readOlder(hosts, hostId, sessionId, describe, engine, from).catch((error) => {
      throw error.isLost || error.tag === 'InvalidCursorError' ? shown(OLDER_GONE_LINE) : error;
    }));

  /** A picture sent with a prompt or named in an answer, as a file of Vega's own media. */
  const readImage = ask('session.image', ['n'], async (message) => {
    const record = await readMessage(message);
    const files = record?.type === 'user' ? (record.files ?? []).map(({ name, source }) => ({ name, file: source?.uri })) : (record?.content ?? []).flatMap(({ type, text }) => (type === 'text' ? describe.files(text) : []));
    const file = files[message.n];
    const { item, error } = (file?.file && (await showImage?.(message.hostId, message.sessionId, file))) || { error: 'görsel bulunamadı' };
    if (!item) throw shown(`Görsel açılamadı: ${error}.`);
    return { item };
  });

  /** Runs `work` on a session the user may open, and says what became of it. */
  const act = async (action, message, work) => {
    const { hostId, sessionId, messageId } = message;
    const base = { type: 'session.done', hostId, sessionId, action, messageId };
    let row = null;
    try {
      row = await findRow(message);
      if (!row) return { ...base, ok: false, message: MISSING_LINE };
      const result = await work(message);
      return { ...base, ok: true, isQueued: result?.isQueued };
    } catch (error) {
      return { ...base, ok: false, message: error.isShown ? error.message : describeFailure(error.message, { hostLabel: labelOf(hostId), engine: row?.engine }).line };
    }
  };

  const send = async (message) => {
    const { hostId, sessionId, messageId, text } = message;
    // A client that can show and delete waiting messages has them wait on the machine; an older one writes into the turn.
    if (message.waits === true) return composer.send(message, device);
    const prompt = String(text ?? '');
    if (!MESSAGE_ID.test(messageId ?? '') || !prompt.trim()) throw new Error('mesaj boş ya da kimliksiz');
    try {
      await hosts.promptSession(hostId, sessionId, { id: messageId, text: prompt, device });
    } catch (error) {
      // The phone sends again what it never heard about; the session having it already is what it wants to hear.
      if (error.tag !== 'ConflictError') throw error;
    }
    return undefined;
  };

  const stop = ({ hostId, sessionId }) => hosts.interruptSession(hostId, sessionId);

  const rename = async ({ hostId, sessionId, title }) => {
    const name = String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS);
    if (!name) throw new Error('ad boş olamaz');
    await hosts.renameSession(hostId, sessionId, name);
  };

  const mute = ({ hostId, sessionId, muted }) => hosts.setSessionNotify(hostId, sessionId, muted !== true);

  const archive = async ({ hostId, sessionId }) => hosts.archiveSessions(hostId, archivableIds(await readSessionRecords(hosts, hostId), sessionId));

  const remove = async ({ hostId, sessionId, confirmed }) => {
    if (confirmed !== true) throw new Error('silme onaylanmadı');
    // The deepest first, so a failure half way leaves no sub-session without its parent.
    for (const { id } of subtreeOf(await readSessionRecords(hosts, hostId), sessionId)) await hosts.deleteSession(hostId, id);
  };

  const pendingNow = async (message) => {
    const row = await findRow(message);
    return row ? readPending(message.hostId, row) : null;
  };

  const settle = async (message) => {
    const pending = await pendingNow(message);
    if (pending?.id !== message.itemId) return { result: 'gone', message: GONE_LINE };
    // A tap on a question must never reach a permission, whatever a client sends.
    if ((pending.kind === 'form') === Boolean(message.decision)) return { result: 'failed', message: 'Bu cevap bu isteğe uymuyor.' };
    const refusal = await reply(message, pending);
    if (refusal) return { result: 'failed', message: refusal };
    return { result: 'sent' };
  };

  return {
    read,
    readChat,
    away,
    readStep,
    readOlder: readBefore,
    readImage,
    send: (message) => act('send', message, send),
    stop: (message) => act('stop', message, stop),
    rename: (message) => act('rename', message, rename),
    mute: (message) => act('mute', message, mute),
    archive: (message) => act('archive', message, archive),
    remove: (message) => act('delete', message, remove),
    choose: (message) => act('choose', message, composer.choose),
    unqueue: (message) => act('unqueue', message, composer.unqueue),
    sendNow: (message) => act('sendNow', message, composer.sendNow),
    markUnread: (message) => act('unread', message, async () => {}),
    async answer(message) {
      let answer;
      try {
        answer = await settle(message);
      } catch (error) {
        answer = { result: 'failed', message: describeFailure(error.message, { hostLabel: hosts.labelOf(message.hostId) }).line };
      }
      const session = await read(message);
      if (answer.result === 'failed' && !session.failed && session.pending?.id !== message.itemId) answer = { result: 'gone', message: GONE_LINE };
      if (answer.result === 'sent' && session.pending?.id === message.itemId) answer = { result: 'failed', message: 'Cevap iletilemedi, yeniden dene.' };
      return { ...session, answer: { itemId: message.itemId, ...answer } };
    },
  };
}

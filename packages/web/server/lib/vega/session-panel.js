import { describeFailure } from './errors.js';
import { readTranscript } from './session-transcript.js';

const MAX_LINES = 3;
const MAX_LINE_CHARS = 600;
const GONE_LINE = 'Bu istek başka yerden cevaplanmış ya da süresi dolmuş.';
const MISSING_LINE = 'Bu oturum artık yok.';
const MESSAGE_ID = /^msg_[0-9A-Za-z]{1,64}$/;

const clipStart = (text) => (text.length > MAX_LINE_CHARS ? `…${text.slice(1 - MAX_LINE_CHARS)}` : text);

// Reads the session's own machine every time, so an answer given elsewhere is never hidden.
export function createSessionPanel({ hosts, rowOf, describe, reply, device }) {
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
  const findRow = async ({ hostId, sessionId }) => (hosts.has(hostId) ? rowOf(hostId, sessionId) : null);

  const readWith = (readWords) => async ({ hostId, sessionId }) => {
    const base = { type: 'session', hostId, sessionId, hostLabel: labelOf(hostId), pending: null, lines: [] };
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
  const readChat = readWith(async (hostId, sessionId, { directory, engine }) => ({
    project: directory.split(/[\\/]/).filter(Boolean).at(-1) ?? '',
    ...(await readTranscript(hosts, hostId, sessionId, describe, engine)),
  }));

  /** Runs `work` on a session the user may open, and says what became of it. */
  const act = async (action, message, work) => {
    const { hostId, sessionId, messageId } = message;
    const base = { type: 'session.done', hostId, sessionId, action, messageId };
    let row = null;
    try {
      row = await findRow(message);
      if (!row) return { ...base, ok: false, message: MISSING_LINE };
      await work(message);
      return { ...base, ok: true };
    } catch (error) {
      return { ...base, ok: false, message: describeFailure(error.message, { hostLabel: labelOf(hostId), engine: row?.engine }).line };
    }
  };

  const send = async ({ hostId, sessionId, messageId, text }) => {
    const prompt = String(text ?? '');
    if (!MESSAGE_ID.test(messageId ?? '') || !prompt.trim()) throw new Error('mesaj boş ya da kimliksiz');
    try {
      await hosts.promptSession(hostId, sessionId, { id: messageId, text: prompt, device });
    } catch (error) {
      // The phone sends again what it never heard about; the session having it already is what it wants to hear.
      if (error.tag !== 'ConflictError') throw error;
    }
  };

  const stop = ({ hostId, sessionId }) => hosts.interruptSession(hostId, sessionId);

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
    send: (message) => act('send', message, send),
    stop: (message) => act('stop', message, stop),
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

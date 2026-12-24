import { describeFailure } from './errors.js';

const MAX_LINES = 3;
const MAX_LINE_CHARS = 600;
const GONE_LINE = 'Bu istek başka yerden cevaplanmış ya da süresi dolmuş.';
const MISSING_LINE = 'Bu oturum artık yok.';

const clipStart = (text) => (text.length > MAX_LINE_CHARS ? `…${text.slice(1 - MAX_LINE_CHARS)}` : text);

// Reads the session's own machine every time, so an answer given elsewhere is never hidden.
export function createSessionPanel({ hosts, rowOf, describe, reply }) {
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

  const read = async ({ hostId, sessionId }) => {
    const base = { type: 'session', hostId, sessionId, hostLabel: hosts.has(hostId) ? hosts.labelOf(hostId) : '', pending: null, lines: [] };
    try {
      const row = hosts.has(hostId) ? await rowOf(hostId, sessionId) : null;
      if (!row) return { ...base, failed: 'missing', message: MISSING_LINE };
      const [pending, lines] = await Promise.all([readPending(hostId, row), readLines(hostId, sessionId)]);
      return { ...base, ...describe.row(row), pending: pending && describe.pending(hostId, sessionId, pending), lines };
    } catch (error) {
      return failed(base, error);
    }
  };

  const pendingNow = async ({ hostId, sessionId }) => {
    const row = hosts.has(hostId) ? await rowOf(hostId, sessionId) : null;
    return row ? readPending(hostId, row) : null;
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

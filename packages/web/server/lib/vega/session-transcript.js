import { describeFailure } from './errors.js';

const MAX_MESSAGES = 30;
// Enough raw records for 30 messages of most sessions in one request; an engine that stores every step apart takes more.
const PAGE_RECORDS = 60;
const MAX_PAGES = 6;
const MAX_CHARS = 512 * 1024;

const secondsOf = ({ time }) => (time?.completed > time?.created ? (time.completed - time.created) / 1000 : 0);

const partsOf = ({ content = [], error }, describe, engine) => {
  const parts = [];
  for (const item of content) {
    if (item.type === 'tool') parts.push({ type: 'steps', count: 1, seconds: secondsOf(item) });
    const text = item.type === 'text' ? describe.text(item.text) : '';
    if (text) parts.push({ type: 'text', text });
  }
  if (error?.message) parts.push({ type: 'failure', text: describeFailure(error.message, { engine }).line });
  return parts;
};

const joinSteps = (parts) => {
  const joined = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (part.type === 'steps' && last?.type === 'steps') {
      last.count += part.count;
      last.seconds += part.seconds;
    } else joined.push({ ...part });
  }
  return joined.map((part) => (part.type === 'steps' ? { ...part, seconds: Math.round(part.seconds) } : part));
};

/** Wire messages, oldest first, as what the chat shows: a prompt, or everything the session said until the next one. */
export function toTranscript(records, describe, engine) {
  const messages = [];
  for (const record of records) {
    if (record.type === 'user') {
      const files = (record.files ?? []).map(({ name }) => describe.prompt(name)).filter(Boolean);
      messages.push({ id: record.id, role: 'user', at: record.time.created, text: describe.prompt(record.text), files });
      continue;
    }
    if (record.type === 'assistant') {
      if (messages.at(-1)?.role !== 'assistant') messages.push({ id: record.id, role: 'assistant', at: record.time.created, parts: [] });
      messages.at(-1).parts.push(...partsOf(record, describe, engine));
    }
    const last = messages.at(-1);
    if (record.type === 'idle' && record.outcome === 'interrupted' && last?.role === 'assistant') last.parts.push({ type: 'stopped' });
  }
  return messages
    .map((message) => (message.role === 'assistant' ? { ...message, parts: joinSteps(message.parts) } : message))
    .filter(({ role, text, files, parts }) => (role === 'user' ? text || files.length > 0 : parts.length > 0));
}

const sizeOf = ({ text, parts = [] }) => (text ?? '').length + parts.reduce((sum, part) => sum + (part.text?.length ?? 0), 0);

/** The newest messages that fit; the newest one stays whole whatever its size. */
const newestThatFit = (messages) => {
  const kept = [];
  let chars = 0;
  for (const message of messages.slice(-MAX_MESSAGES).reverse()) {
    chars += sizeOf(message);
    if (kept.length > 0 && chars > MAX_CHARS) break;
    kept.unshift(message);
  }
  return kept;
};

/** The last messages of both sides from the session's own machine, and whether older ones exist. */
export async function readTranscript(hosts, hostId, sessionId, describe, engine) {
  const route = `/api/session/${encodeURIComponent(sessionId)}/message?limit=${PAGE_RECORDS}`;
  const records = [];
  let messages = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data = [], cursor: next } = await hosts.getJson(hostId, cursor ? `${route}&cursor=${encodeURIComponent(cursor)}` : route);
    records.unshift(...data.toReversed());
    messages = toTranscript(records, describe, engine);
    cursor = next?.next ?? null;
    if (!cursor || messages.length > MAX_MESSAGES) break;
  }
  const kept = newestThatFit(messages);
  return { messages: kept, hasOlder: Boolean(cursor) || kept.length < messages.length };
}

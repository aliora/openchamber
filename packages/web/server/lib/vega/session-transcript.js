import { describeFailure } from './errors.js';
import { stepRow } from './session-steps.js';

const MAX_MESSAGES = 30;
// Enough raw records for 30 messages of most sessions in one request; an engine that stores every step apart takes more.
const PAGE_RECORDS = 60;
const MAX_PAGES = 6;
const MAX_CHARS = 512 * 1024;
const MAX_DIFF_PREVIEWS = 60;
const STEP_RANK = { streaming: 0, running: 1, completed: 2, error: 2 };

const secondsOf = ({ time }) => (time?.completed > time?.created ? (time.completed - time.created) / 1000 : 0);
const isImage = ({ mime }) => /^image\//.test(mime ?? '');

// A word, a number or a sign, with the marks around it. No password or key can be told by this much of a word: after
// a name such as `password:` the mask hides any beginning, and the other forms all go on past one of the marks left out.
const PLAIN_START = /^["'“‘«([*_`]*(?:[\p{L}\p{M}]+|\d+|\p{Extended_Pictographic}+)?[.,;:!?…"'”’»)\]*_`]*/u;
// The keys that go on in letters from their first one.
const KEY_START = /AIza|eyJ|AKIA/;

/**
 * Text still being written, up to where the mask can judge it: half of a key is not known for one yet, so what may
 * be one is held back until its word is whole. A plain last word is not, as an engine may tell seconds later that the text is over.
 */
export const settledText = (text) => {
  let start = text.length;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  const plain = PLAIN_START.exec(text.slice(start))[0];
  const key = plain.search(KEY_START);
  return text.slice(0, start) + (key < 0 ? plain : plain.slice(0, key));
};

/** A tool call as the chat needs it; what it printed is left behind. */
export const toolItem = (item, messageId, describe, rich) => ({
  key: item.id,
  type: 'tool',
  rank: STEP_RANK[item.state?.status] ?? 2,
  seconds: secondsOf(item),
  row: rich ? stepRow(item, messageId, describe) : undefined,
});

export const textItem = (ordinal, text, isOpen) => ({ key: `text:${ordinal}`, type: 'text', text, isOpen });

const itemsOf = (record, describe, rich) => {
  const content = (record.content ?? []).filter(({ type, text }) => type !== 'text' || text);
  let texts = 0;
  return content.flatMap((item, index) => {
    if (item.type === 'tool') return [toolItem(item, record.id, describe, rich)];
    if (item.type !== 'text') return [];
    texts += 1;
    return [textItem(texts - 1, item.text, !record.time?.completed && index === content.length - 1)];
  });
};

/** A wire message reduced to what the chat shows of it. */
const digest = (record, describe, engine, rich) => {
  const base = { id: record.id, type: record.type, at: record.time?.created };
  if (record.type === 'user') {
    const files = record.files ?? [];
    const message = { id: record.id, role: 'user', at: base.at, text: describe.prompt(record.text), files: files.map(({ name }) => describe.prompt(name)).filter(Boolean) };
    const images = files.flatMap((file, n) => (isImage(file) ? [{ n, name: describe.prompt(file.name) }] : []));
    if (rich && images.length > 0) message.images = images;
    return { ...base, message };
  }
  if (record.type !== 'assistant') return { ...base, outcome: record.outcome };
  const { error } = record;
  return {
    ...base,
    isComplete: Boolean(record.time?.completed),
    items: itemsOf(record, describe, rich),
    failure: error?.message && { type: 'failure', text: describeFailure(error.message, { engine }).line },
  };
};

const textPartsOf = (item, describe, rich) => {
  if (item.parts) return item.parts;
  const text = describe.text(item.isOpen ? settledText(item.text) : item.text);
  const parts = text ? [{ type: 'text', text }] : [];
  if (rich && !item.isOpen) parts.push(...describe.files(item.text).map(({ name }) => ({ type: 'image', name })));
  if (!item.isOpen) item.parts = parts;
  return parts;
};

const partsOf = ({ id, items, failure }, describe, rich) => {
  let images = 0;
  const parts = items.flatMap((item) => {
    if (item.type === 'text') {
      return textPartsOf(item, describe, rich).map((part) => (part.type === 'image' ? { ...part, messageId: id, n: images++ } : part));
    }
    if (!rich) return [{ type: 'steps', count: 1, seconds: item.seconds }];
    return item.row ? [{ type: 'steps', count: 1, seconds: item.seconds, steps: [item.row] }] : [];
  });
  return failure ? [...parts, failure] : parts;
};

const joinSteps = (parts) => {
  const joined = [];
  let previews = 0;
  // Only so many changes are shown in the chat itself; the rest open on their own.
  const withinPreviews = (row) => {
    if (!row.diffs) return row;
    previews += row.diffs.length;
    return previews > MAX_DIFF_PREVIEWS ? { ...row, diffs: row.diffs.map((diff) => ({ ...diff, lines: [] })) } : row;
  };
  for (const part of parts) {
    const steps = part.steps?.map(withinPreviews);
    const last = joined.at(-1);
    if (part.type === 'steps' && last?.type === 'steps') {
      last.count += part.count;
      last.seconds += part.seconds;
      last.steps?.push(...steps);
    } else joined.push(steps ? { ...part, steps } : { ...part });
  }
  return joined.map((part) => (part.type === 'steps' ? { ...part, seconds: Math.round(part.seconds) } : part));
};

/**
 * Digests, oldest first, as what the chat shows: a prompt, or everything the session said until the next one.
 * `rich` tells the steps one by one and the pictures of a text, for a client that draws them.
 */
export function assemble(records, describe, { rich = false, isStopped = false } = {}) {
  const messages = [];
  const say = (record, parts) => {
    if (parts.length === 0) return;
    if (messages.at(-1)?.role !== 'assistant') messages.push({ id: record.id, role: 'assistant', at: record.at, parts: [] });
    messages.at(-1).parts.push(...parts);
  };
  for (const record of records) {
    if (record.type === 'user') messages.push(record.message);
    if (record.type === 'assistant') say(record, partsOf(record, describe, rich));
    if (record.type === 'idle' && record.outcome === 'interrupted' && messages.length > 0) say(record, [{ type: 'stopped' }]);
  }
  const last = records.at(-1);
  if (isStopped && last?.type === 'user') say({ id: `${last.id}_stopped`, at: last.at }, [{ type: 'stopped' }]);
  return messages
    .map((message) => (message.role === 'assistant' ? { ...message, parts: joinSteps(message.parts) } : message))
    .filter(({ role, text, files }) => role === 'assistant' || text || files.length > 0);
}

/** Wire messages, oldest first, as what the chat shows. */
export const toTranscript = (records, describe, engine, options) =>
  assemble(records.map((record) => digest(record, describe, engine, options?.rich)), describe, options);

const sizeOf = ({ text, parts = [] }) =>
  (text ?? '').length + parts.reduce((sum, part) => sum + (part.steps ? JSON.stringify(part.steps).length : (part.text?.length ?? 0)), 0);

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

/**
 * The last messages of both sides from the session's own machine, and whether older ones exist. `turn` is what the
 * newest answer was made of, for the words that follow it.
 */
export async function readTranscript(hosts, hostId, sessionId, describe, engine, options = {}) {
  const route = `/api/session/${encodeURIComponent(sessionId)}/message?limit=${PAGE_RECORDS}`;
  const records = [];
  let messages = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data = [], cursor: next } = await hosts.getJson(hostId, cursor ? `${route}&cursor=${encodeURIComponent(cursor)}` : route);
    records.unshift(...data.toReversed().map((record) => digest(record, describe, engine, options.rich)));
    messages = assemble(records, describe, options);
    cursor = next?.next ?? null;
    if (!cursor || messages.length > MAX_MESSAGES) break;
  }
  const kept = newestThatFit(messages);
  const start = Math.max(0, records.findLastIndex(({ type }) => type === 'user'));
  return { messages: kept, hasOlder: Boolean(cursor) || kept.length < messages.length, turn: records.slice(start) };
}

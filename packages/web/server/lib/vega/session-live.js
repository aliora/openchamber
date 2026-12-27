import { assemble, textItem, toolItem } from './session-transcript.js';

const ENDED = /^session\.(?:step\.ended|execution\.(?:succeeded|failed|interrupted))$/;
const isNewer = (live, read) => (live.type === 'text' ? live.text.length >= read.text.length : live.rank >= read.rank);

/**
 * The text each running session is writing right now. A chat opened in the middle of a sentence reads its first half
 * from here; the history alone does not say where the pieces that follow belong.
 */
export function createOpenRuns() {
  const runs = new Map();
  const keyOf = (hostId, sessionId) => `${hostId}\n${sessionId}`;
  return {
    onEvent(hostId, sessionId, { type, data }) {
      const key = keyOf(hostId, sessionId);
      if (type === 'session.text.started') runs.set(key, { messageId: data.assistantMessageID, ordinal: data.ordinal, text: '' });
      else if (type === 'session.text.delta') {
        const run = runs.get(key);
        if (run && run.messageId === data.assistantMessageID && run.ordinal === data.ordinal) run.text += data.delta;
      } else if (type === 'session.text.ended' || ENDED.test(type)) runs.delete(key);
    },
    of: (hostId, sessionId) => runs.get(keyOf(hostId, sessionId)),
    /** Pieces were missed, so what is kept no longer joins with what comes. */
    forget(hostId) {
      for (const key of runs.keys()) if (key.startsWith(`${hostId}\n`)) runs.delete(key);
    },
  };
}

/**
 * The answer a session is giving, from its last reading and the events since. Text only grows and a step only moves
 * on, so whichever of the two knows more of an item is right, and an event told twice changes nothing.
 */
export function createLiveTurn(describe, run) {
  const records = new Map();
  let turn = [];
  // A prompt or a new turn is not in the last reading yet, so what is said from here on may answer something unread.
  let isBehind = false;

  const recordOf = (id, at) => {
    if (!records.has(id)) records.set(id, { id, type: 'assistant', at, items: new Map(), tools: new Map(), isWaiting: isBehind });
    return records.get(id);
  };
  if (run) recordOf(run.messageId).items.set(`text:${run.ordinal}`, textItem(run.ordinal, run.text, true));

  const onText = (record, type, { ordinal, delta, text }) => {
    const key = `text:${ordinal}`;
    if (type === 'session.text.started') record.items.set(key, textItem(ordinal, '', true));
    else if (type === 'session.text.ended') record.items.set(key, textItem(ordinal, text, false));
    else {
      const item = record.items.get(key);
      if (!item) return 'unknown';
      if (item.isOpen) item.text += delta;
    }
    return 'changed';
  };

  const onTool = (record, type, { id, name, input, content, metadata, error }, at) => {
    if (type === 'session.tool.input.started') record.tools.set(id, { id, name, state: { status: 'streaming' }, time: { created: at } });
    const tool = record.tools.get(id);
    if (!tool) return 'unknown';
    const { state } = tool;
    if (metadata) state.metadata = metadata;
    if (type === 'session.tool.called') Object.assign(state, { status: 'running', input });
    if (type === 'session.tool.success' || type === 'session.tool.failed') {
      state.status = type === 'session.tool.success' ? 'completed' : 'error';
      tool.time.completed = at;
    }
    record.items.set(id, toolItem({ ...tool, state: { ...state, content, error } }, record.id, describe, true));
    return 'changed';
  };

  /** A call that was only announced when its step ended never ran. */
  const itemsLeft = (record) => [...record.items.values()].filter((item) => !record.isOver || item.type === 'text' || item.rank > 0);

  const merged = () => {
    const read = turn.map((record) => {
      const live = records.get(record.id);
      if (!live || record.isComplete) return record;
      const items = new Map(itemsLeft(live).map((item) => [item.key, item]));
      const known = record.items.map((item) => {
        const other = items.get(item.key);
        items.delete(item.key);
        return other && isNewer(other, item) ? other : item;
      });
      return { ...record, items: [...known, ...items.values()] };
    });
    const isRead = new Set(turn.map(({ id }) => id));
    const prompt = turn[0]?.type === 'user' ? turn[0].id : null;
    const rest = [...records.values()].filter((record) => !isRead.has(record.id) && !record.isWaiting && (record.prompt === undefined || record.prompt === prompt));
    for (const record of rest) record.prompt = prompt;
    return [...read, ...rest.map((record) => ({ ...record, items: itemsLeft(record) }))];
  };

  return {
    /** Takes an event in: `changed`, `unknown` when only a new reading can tell what it belongs to, or nothing. */
    onEvent({ type, data, created }) {
      const [, kind] = type.split('.');
      const id = data.assistantMessageID;
      if (!id) return undefined;
      if (type === 'session.step.started') {
        recordOf(id, created);
        return undefined;
      }
      if (type === 'session.step.ended') {
        recordOf(id, created).isOver = true;
        return 'changed';
      }
      if (kind === 'text') return onText(recordOf(id, created), type, data);
      if (kind === 'tool') return onTool(recordOf(id, created), type, data, created);
      return undefined;
    },
    fallBehind() {
      isBehind = true;
    },
    /** Pieces were missed: a text or a step that was open is only known from the next reading on. */
    forget() {
      for (const record of records.values()) {
        for (const [key, item] of record.items) if (item.isOpen || item.rank < 2) record.items.delete(key);
        record.tools.clear();
      }
    },
    beginRead() {
      for (const record of records.values()) record.wasOver = record.isOver;
    },
    /** A new reading. `isCurrent` when nothing it should know happened since it began. */
    read(records_, isCurrent) {
      turn = records_;
      const complete = new Set(turn.filter(({ isComplete }) => isComplete).map(({ id }) => id));
      if (isCurrent) isBehind = false;
      for (const record of records.values()) {
        if (complete.has(record.id) || (isCurrent && record.wasOver)) records.delete(record.id);
        else if (isCurrent) record.isWaiting = false;
      }
    },
    /** The answer as it stands, or null before its first word. */
    answer(isStopped) {
      const last = assemble(merged(), describe, { rich: true, isStopped }).at(-1);
      return last?.role === 'assistant' ? last : null;
    },
  };
}

const isSame = (left, right) => left === right || JSON.stringify(left) === JSON.stringify(right);
const sameCount = (left, right) => {
  let count = 0;
  while (count < left.length && count < right.length && isSame(left[count], right[count])) count += 1;
  return count;
};

/**
 * What a client that shows `sent` needs to show `next`, or null. The first `keep` parts stay; `append` continues the
 * text of the last of them, `steps` replaces its rows after the first `steps.keep`; `parts` follow them.
 */
export function livePatch(sent, next) {
  const before = sent?.id === next.id ? sent.parts : [];
  const keep = sameCount(before, next.parts);
  if (sent?.id === next.id && keep === before.length && keep === next.parts.length) return null;
  const base = { messageId: next.id, at: next.at };
  const [old, now] = [before[keep], next.parts[keep]];
  if (old?.type === 'text' && now?.type === 'text' && now.text.startsWith(old.text)) {
    return { ...base, keep: keep + 1, append: now.text.slice(old.text.length), parts: next.parts.slice(keep + 1) };
  }
  if (old?.type === 'steps' && now?.type === 'steps') {
    const same = sameCount(old.steps, now.steps);
    return { ...base, keep: keep + 1, steps: { count: now.count, seconds: now.seconds, keep: same, steps: now.steps.slice(same) }, parts: next.parts.slice(keep + 1) };
  }
  return { ...base, keep, parts: next.parts.slice(keep) };
}

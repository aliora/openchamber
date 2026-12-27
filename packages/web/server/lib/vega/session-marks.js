import { readJsonRecord, timesOf, writeJsonRecord } from './json-file.js';

const MAX_VIEWED = 1000;
const MARKED_UNREAD = 0;

/**
 * Which sessions the owner has looked at from the phone, kept on this machine for every machine.
 * A session is unread when its last turn ended after the owner last had it open, or when the owner marked it so.
 * Turns that ended before the first run count as read.
 */
export function createSessionMarks({ file, now = Date.now, logger = console }) {
  const saved = file ? readJsonRecord(file, 'session marks', logger) : {};
  const viewed = timesOf(saved.viewed);
  let since = Number.isFinite(saved.since) ? saved.since : now();
  const keyOf = (hostId, sessionId) => `${hostId}:${sessionId}`;

  const write = () => {
    const seen = [...viewed].filter(([, at]) => at !== MARKED_UNREAD).sort(([, left], [, right]) => left - right);
    // What is forgotten must not turn unread again, so the line everything older counts as read by moves up with it.
    for (const [key, at] of seen.slice(0, -MAX_VIEWED)) {
      viewed.delete(key);
      since = Math.max(since, at);
    }
    if (file) writeJsonRecord(file, { since, viewed: Object.fromEntries(viewed) });
  };
  const set = (key, at) => {
    viewed.set(key, at);
    write();
  };
  if (!Number.isFinite(saved.since)) write();

  return {
    isUnread(hostId, sessionId, endedAt = 0) {
      const at = viewed.get(keyOf(hostId, sessionId));
      return at === MARKED_UNREAD || endedAt > Math.max(at ?? 0, since);
    },
    view: (hostId, sessionId) => set(keyOf(hostId, sessionId), now()),
    markUnread: (hostId, sessionId) => set(keyOf(hostId, sessionId), MARKED_UNREAD),
  };
}

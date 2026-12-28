import { LOCAL_HOST_ID } from './hosts.js';
import { maskSecrets } from './secret-mask.js';

const GROUP_MS = 4000;
// A shorter turn is the user chatting in that session's own window; the result is already in front of them.
const MIN_FINISHED_TURN_MS = 20 * 1000;
const MAX_NAMED_SESSIONS = 3;
const MAX_TITLE_CHARS = 60;
const COUNT_WORDS = ['', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz', 'on'];
export const WAITING_STATES = new Set(['waiting-input', 'waiting-permission']);
const ENDINGS = { 'session.execution.succeeded': 'finished', 'session.execution.failed': 'failed' };
const ASKS = new Set(['form.created', 'permission.asked']);
const ASK_ENDS = new Set(['form.replied', 'form.cancelled', 'permission.replied']);
const VERBS = [
  ['failed', 'hata verdi'],
  ['finished', 'bitti'],
  ['waiting-input', 'cevap bekliyor'],
  ['waiting-permission', 'izin bekliyor'],
];

export const shortTitle = (title) => {
  const text = maskSecrets(String(title ?? '')).replace(/\s+/g, ' ').trim() || 'Adsız oturum';
  return text.length <= MAX_TITLE_CHARS ? text : text.slice(0, MAX_TITLE_CHARS + 1).replace(/\s+\S*$/, '').slice(0, MAX_TITLE_CHARS);
};

const joinNames = (names) => {
  const named = names.slice(0, MAX_NAMED_SESSIONS);
  const rest = names.length - named.length;
  if (rest > 0) return `${named.join(', ')} ve ${COUNT_WORDS[rest] ?? rest} oturum daha`;
  return named.length > 1 ? `${named.slice(0, -1).join(', ')} ve ${named.at(-1)}` : named[0];
};

/** Whether any session below `row` is still at work or waiting. */
export const isBusyBelow = (row, childrenOf) => {
  const seen = new Set([row.id]);
  const queue = [...(childrenOf.get(row.id) ?? [])];
  for (const child of queue) {
    if (seen.has(child.id)) continue;
    if (child.state === 'running' || WAITING_STATES.has(child.state)) return true;
    seen.add(child.id);
    queue.push(...(childrenOf.get(child.id) ?? []));
  }
  return false;
};

/** One spoken text for `[{ kind, name }]`, a sentence per kind; `away` says it happened while Vega slept. */
export const formatWatchNews = (news, { away = false } = {}) => {
  const sentences = VERBS.flatMap(([kind, verb]) => {
    const names = news.filter((item) => item.kind === kind).map((item) => item.name);
    return names.length ? [`${joinNames(names)} ${verb}.`] : [];
  });
  const endedAway = away && news.some((item) => item.kind === 'finished' || item.kind === 'failed');
  return `${endedAway ? 'Sen yokken ' : ''}${sentences.join(' ')}`;
};

/**
 * Tells the user when a main session Vega did not open finishes, fails or needs an answer. Events only mark a
 * session; what is said comes from the host's session list, read after a short wait, so a request another rule
 * already answered and a session already working again say nothing. While Vega sleeps the marks are kept and
 * told on the next wake, with the sessions waiting at that moment.
 */
export function createSessionWatch({ hosts, isVegaSession, say, now = Date.now, timers = globalThis, logger = console }) {
  const startedAt = new Map();
  const marks = new Map();
  const toldWaiting = new Set();
  let awake = false;
  let away = false;
  let timer = null;

  const keyOf = (hostId, sessionId) => `${hostId}:${sessionId}`;

  const newsOf = (hostId, sessions, taken, scanWaiting) => {
    const childrenOf = Map.groupBy(sessions, (row) => row.parentID);
    return sessions.flatMap((row) => {
      const key = keyOf(hostId, row.id);
      const mark = taken.get(key);
      if (row.parentID || (!mark && !scanWaiting) || isVegaSession(hostId, row.id)) return [];
      const name = `${hostId === LOCAL_HOST_ID ? '' : `${hosts.labelOf(hostId)} üzerinde `}${shortTitle(row.title)}`;
      if (WAITING_STATES.has(row.state)) {
        if (toldWaiting.has(key)) return [];
        toldWaiting.add(key);
        return [{ kind: row.state, name }];
      }
      const ended = mark === 'finished' || mark === 'failed';
      // A manager session ends its turn while its workers go on; it is done when they are.
      if (!ended || row.state === 'running' || isBusyBelow(row, childrenOf)) return [];
      return [{ kind: mark, name }];
    });
  };

  const keepForLater = (taken, hostId) => {
    for (const [key, mark] of taken) if (key.startsWith(`${hostId}:`) && !marks.has(key)) marks.set(key, mark);
  };

  const gather = async () => {
    timers.clearTimeout(timer);
    timer = null;
    const wasAway = away;
    away = false;
    const taken = new Map(marks);
    marks.clear();
    const hostIds = hosts.list().map((host) => host.id).filter((id) => wasAway || [...taken.keys()].some((key) => key.startsWith(`${id}:`)));
    const summaries = await Promise.allSettled(hostIds.map((id) => hosts.getJson(id, '/api/sessions/summary')));
    const news = hostIds.flatMap((id, index) => {
      const { status, value, reason } = summaries[index];
      if (awake && status === 'fulfilled') return newsOf(id, value?.sessions ?? [], taken, wasAway);
      if (reason) logger.warn('[vega] session watch:', reason.message);
      keepForLater(taken, id);
      return [];
    });
    return { news, wasAway };
  };

  const flush = async () => {
    const { news, wasAway } = await gather();
    if (news.length > 0) say(formatWatchNews(news, { away: wasAway }), news);
  };

  const schedule = () => {
    if (awake && !timer) timer = timers.setTimeout(() => void flush(), GROUP_MS);
  };

  return {
    onEvent(hostId, { type, data }) {
      const key = keyOf(hostId, data.sessionID ?? data.form?.sessionID);
      if (type === 'session.execution.started') {
        startedAt.set(key, now());
        marks.delete(key);
        return;
      }
      if (ASK_ENDS.has(type)) {
        toldWaiting.delete(key);
        return;
      }
      if (ASKS.has(type)) {
        marks.set(key, 'waiting');
        schedule();
        return;
      }
      const ending = ENDINGS[type];
      if (!ending) return;
      const tookMs = now() - (startedAt.get(key) ?? 0);
      startedAt.delete(key);
      toldWaiting.delete(key);
      if (ending === 'finished' && tookMs < MIN_FINISHED_TURN_MS) return;
      marks.set(key, ending);
      schedule();
    },
    wake() {
      if (awake) return;
      awake = true;
      away = true;
      schedule();
    },
    /** Wakes like `wake`, but hands the news of the time away over instead of saying it, with every session that still waits. */
    async wakeForNews() {
      toldWaiting.clear();
      awake = true;
      away = true;
      return (await gather()).news;
    },
    sleep() {
      awake = false;
      timers.clearTimeout(timer);
      timer = null;
    },
  };
}

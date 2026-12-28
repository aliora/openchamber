import { createLiveTurn, createOpenRuns, livePatch } from './session-live.js';

const GROUP_MS = 300;
const LIVE_MS = 100;
const REREAD_MS = 1000;
// As in the list of sessions: a machine that says nothing for this long counts as away.
const SLOW_MS = 5000;
const AWAY_REREAD_MS = 10_000;
// A request to a machine that lost its network can hang for minutes, also after the machine is back.
const GIVE_UP_MS = 30_000;
// More than this still on its way to a client means a slow line: the next words wait and go together.
const MAX_WAITING_BYTES = 256 * 1024;
// A message that arrived, a turn that began or ended, a question or a permission.
const CHANGES = /^(?:session\.(?:execution|inbox)|form|permission)\./;

/**
 * Keeps the one session each client has open up to date. `read` runs again when that session changes; for a client
 * that asked for `live`, what is written in between is sent as it comes. `onSeen` is told a session's place when a
 * client opens it and when it leaves it. `away` makes what a client is told of a machine that does not answer.
 */
export function createOpenSessions({ read, away, send, describe, onSeen = () => {}, timers = globalThis, now = Date.now, logger = console }) {
  const watched = new Map();
  const openRuns = createOpenRuns();

  const readOnce = async (ws, watch, reading) => {
    watch.live?.beginRead();
    // The reading goes on: a machine that is only slow is shown as soon as it answers.
    const isCurrent = () => watched.get(ws) === watch && watch.reading === reading;
    const slow = timers.setTimeout(() => {
      if (isCurrent()) send(ws, away(ws, watch.place));
    }, SLOW_MS);
    const giveUp = timers.setTimeout(() => {
      if (!isCurrent()) return;
      watch.reading = null;
      void refresh(ws, watch);
    }, GIVE_UP_MS);
    const { turn, isStopped, ...session } = await read(ws, watch.place, { live: Boolean(watch.live) }).finally(() => {
      timers.clearTimeout(slow);
      timers.clearTimeout(giveUp);
    });
    if (!isCurrent()) return;
    if (watch.live && turn) {
      watch.live.read(turn, !watch.isStale && !watch.timer);
      watch.isStopped = isStopped;
      const answer = watch.live.answer(isStopped);
      const older = session.messages.at(-1)?.role === 'assistant' ? session.messages.slice(0, -1) : session.messages;
      if (answer) session.messages = [...older, answer];
      watch.sent = answer;
      watch.sentAt = now();
      watch.isRead = true;
    }
    send(ws, session);
    if (session.failed === 'unreachable') readSoon(ws, watch, AWAY_REREAD_MS);
  };

  const refresh = async (ws, watch) => {
    if (watch.reading) {
      watch.isStale = true;
      return;
    }
    const reading = Symbol('reading');
    watch.reading = reading;
    try {
      do {
        watch.isStale = false;
        await readOnce(ws, watch, reading);
      } while (watch.isStale && watched.get(ws) === watch && watch.reading === reading);
    } catch (error) {
      logger.warn('[vega] open session was not read:', error.message);
    } finally {
      if (watch.reading === reading) watch.reading = null;
    }
  };

  const close = (ws) => {
    const watch = watched.get(ws);
    timers.clearTimeout(watch?.timer);
    timers.clearTimeout(watch?.liveTimer);
    watched.delete(ws);
    if (watch) onSeen(watch.place);
  };

  const readSoon = (ws, watch, delay) => {
    const at = now() + delay;
    if (watch.timer && watch.readAt <= at) return;
    timers.clearTimeout(watch.timer);
    watch.readAt = at;
    watch.timer = timers.setTimeout(() => {
      watch.timer = null;
      void refresh(ws, watch);
    }, delay);
  };

  const sendSoon = (ws, watch) => {
    if (watch.liveTimer) return;
    const wait = ws.bufferedAmount > MAX_WAITING_BYTES ? LIVE_MS : Math.max(0, watch.sentAt + LIVE_MS - now());
    watch.liveTimer = timers.setTimeout(() => {
      watch.liveTimer = null;
      // The first reading brings all of it.
      if (!watch.isRead) return;
      if (ws.bufferedAmount > MAX_WAITING_BYTES) {
        sendSoon(ws, watch);
        return;
      }
      const answer = watch.live.answer(watch.isStopped);
      const patch = answer && livePatch(watch.sent, answer);
      if (!patch) return;
      send(ws, { type: 'session.live', ...watch.place, ...patch });
      watch.sent = answer;
      watch.sentAt = now();
    }, wait);
  };

  const each = function* each(hostId, sessionId) {
    for (const [ws, watch] of watched) {
      if (watch.place.hostId === hostId && (sessionId === undefined || watch.place.sessionId === sessionId)) yield [ws, watch];
    }
  };

  return {
    open(ws, { hostId, sessionId, live = false }) {
      const current = watched.get(ws);
      if (current?.place.hostId === hostId && current.place.sessionId === sessionId && Boolean(current.live) === live) return refresh(ws, current);
      close(ws);
      const watch = {
        place: { hostId, sessionId },
        live: live ? createLiveTurn(describe, openRuns.of(hostId, sessionId)) : null,
        sent: null,
        sentAt: 0,
        timer: null,
        liveTimer: null,
        isRead: false,
        reading: null,
        isStale: false,
      };
      watched.set(ws, watch);
      onSeen(watch.place);
      return refresh(ws, watch);
    },
    close,
    isOpen: (hostId, sessionId) => !each(hostId, sessionId).next().done,
    onEvent(hostId, sessionId, { type, data = {}, created = now() }) {
      openRuns.onEvent(hostId, sessionId, { type, data });
      const isChange = CHANGES.test(type);
      for (const [ws, watch] of each(hostId, sessionId)) {
        if (isChange) {
          watch.live?.fallBehind();
          readSoon(ws, watch, GROUP_MS);
        }
        const effect = watch.live?.onEvent({ type, data, created });
        if (effect === 'unknown') readSoon(ws, watch, REREAD_MS);
        if (effect === 'changed') sendSoon(ws, watch);
      }
    },
    /** What happened while a machine was away is not told again, so its open sessions are read again. */
    hostChanged(hostId) {
      openRuns.forget(hostId);
      for (const [ws, watch] of each(hostId)) {
        watch.live?.forget();
        // What was asked before may hang until a proxy gives up on it.
        watch.reading = null;
        readSoon(ws, watch, GROUP_MS);
      }
    },
    dispose() {
      for (const ws of [...watched.keys()]) close(ws);
    },
  };
}

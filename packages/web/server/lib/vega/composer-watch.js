const GROUP_MS = 300;
// A message queued, or a choice made, in a window of OpenChamber raises no event here.
const REREAD_MS = 4000;
const CHANGES = /^(?:session\.(?:execution|inbox|created|updated|metadata)|form|permission)\b/;

/** Keeps the choices and waiting messages of the one session each client has open up to date; says them only when they changed. */
export function createComposerWatch({ read, send, timers = globalThis, logger = console }) {
  const watched = new Map();

  const plan = (ws, watch, delay) => {
    timers.clearTimeout(watch.timer);
    watch.timer = timers.setTimeout(() => void refresh(ws, watch), delay);
  };

  const refresh = async (ws, watch) => {
    timers.clearTimeout(watch.timer);
    if (watch.isReading) {
      watch.isStale = true;
      return;
    }
    watch.isReading = true;
    try {
      do {
        watch.isStale = false;
        const state = await read(watch.place);
        if (watched.get(ws) !== watch) return;
        const text = JSON.stringify(state);
        if (watch.isStale || text === watch.sent) continue;
        watch.sent = text;
        send(ws, state);
      } while (watch.isStale);
    } catch (error) {
      logger.warn('[vega] the choices of an open session were not read:', error.message);
    } finally {
      watch.isReading = false;
      if (watched.get(ws) === watch) plan(ws, watch, REREAD_MS);
    }
  };

  const close = (ws) => {
    timers.clearTimeout(watched.get(ws)?.timer);
    watched.delete(ws);
  };

  const soon = (hostId, sessionId, delay) => {
    for (const [ws, watch] of watched) {
      if (watch.place.hostId === hostId && (sessionId === undefined || watch.place.sessionId === sessionId)) plan(ws, watch, delay);
    }
  };

  return {
    /** A client that opens the same session again has lost what it knew, so it is told in any case. */
    open(ws, { hostId, sessionId }) {
      close(ws);
      const watch = { place: { hostId, sessionId }, timer: null, sent: null, isReading: false, isStale: false };
      watched.set(ws, watch);
      return refresh(ws, watch);
    },
    close,
    onEvent(hostId, sessionId, { type }) {
      if (sessionId && CHANGES.test(type)) soon(hostId, sessionId, GROUP_MS);
    },
    /** After an order of the phone's own, or when a machine came back. */
    changed: (hostId, sessionId) => soon(hostId, sessionId, 0),
    dispose() {
      for (const ws of [...watched.keys()]) close(ws);
    },
  };
}

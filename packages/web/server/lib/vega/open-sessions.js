const GROUP_MS = 300;
// A message that arrived, a turn that began or ended, a question or a permission: never the text while it is written.
const CHANGES = /^(?:session\.(?:execution|inbox)|form|permission)\./;

/** Keeps the one session each client has open up to date: `read` runs again when that session changes. */
export function createOpenSessions({ read, send, timers = globalThis }) {
  const watched = new Map();

  const refresh = async (ws, watch) => {
    if (watch.isReading) {
      watch.isStale = true;
      return;
    }
    watch.isReading = true;
    do {
      watch.isStale = false;
      const session = await read(ws, watch.place);
      if (watched.get(ws) === watch) send(ws, session);
    } while (watch.isStale && watched.get(ws) === watch);
    watch.isReading = false;
  };

  const close = (ws) => {
    timers.clearTimeout(watched.get(ws)?.timer);
    watched.delete(ws);
  };

  const changed = (matches) => {
    for (const [ws, watch] of watched) {
      if (!matches(watch.place) || watch.timer) continue;
      watch.timer = timers.setTimeout(() => {
        watch.timer = null;
        void refresh(ws, watch);
      }, GROUP_MS);
    }
  };

  return {
    open(ws, { hostId, sessionId }) {
      const current = watched.get(ws);
      if (current?.place.hostId === hostId && current.place.sessionId === sessionId) return refresh(ws, current);
      close(ws);
      const watch = { place: { hostId, sessionId }, timer: null, isReading: false, isStale: false };
      watched.set(ws, watch);
      return refresh(ws, watch);
    },
    close,
    onEvent(hostId, sessionId, type) {
      if (CHANGES.test(type)) changed((place) => place.hostId === hostId && place.sessionId === sessionId);
    },
    /** What happened while a machine was away is not told again, so its open sessions are read again. */
    hostChanged: (hostId) => changed((place) => place.hostId === hostId),
    dispose() {
      for (const ws of [...watched.keys()]) close(ws);
    },
  };
}

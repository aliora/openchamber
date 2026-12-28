// The phone may be locked or away for hours; a request nobody answered in this time is refused.
const MAX_WAIT_MS = 12 * 60 * 60 * 1000;

/** What waits for the owner outside the jobs: a guarded connector call of the brain, or a phone action that needs a yes. */
export function createOwnerAsks({ publish, byTouch = () => false, now = Date.now, timers = globalThis }) {
  const waiting = new Map();

  // `byTouch` marks one read aloud during a nap: a spoken yes or no never answers it.
  const take = (id) => {
    const ask = waiting.get(id);
    if (!ask) return null;
    waiting.delete(id);
    timers.clearTimeout(ask.timer);
    publish();
    return ask;
  };
  const refuse = (id, reason) => take(id)?.settle({ approved: false, reason, via: 'system' });

  return {
    /** The one on the screen: the oldest, so a new question never slides under a finger. */
    current: () => waiting.values().next().value ?? null,
    get: (id) => waiting.get(id) ?? null,
    list: () => [...waiting.values()],
    /**
     * `settle({ approved, reason, via })` runs once: on the owner's answer, or when nobody can give one any more.
     * `scope` is what "do not ask again today" would cover, null when it cannot be given.
     */
    open(item, { scope = null, settle }) {
      waiting.set(item.id, { item, scope, settle, openedAt: now(), byTouch: byTouch(), timer: timers.setTimeout(() => refuse(item.id, 'expired'), MAX_WAIT_MS) });
      publish();
    },
    answer: (id, approved, via = 'screen') => take(id)?.settle({ approved, reason: approved ? 'approved' : 'declined', via }),
    /** The asker no longer waits, so there is nobody to answer. */
    forget: (id) => void take(id),
    closeAll(reason, isMeant = () => true) {
      for (const ask of [...waiting.values()]) if (isMeant(ask)) refuse(ask.item.id, reason);
    },
    dispose() {
      for (const { timer } of waiting.values()) timers.clearTimeout(timer);
      waiting.clear();
    },
  };
}

/** What waits for the owner outside the jobs: a guarded connector call of the brain, or a phone action that needs a yes. */
export function createOwnerAsks({ publish }) {
  const waiting = new Map();

  const take = (id) => {
    const ask = waiting.get(id);
    if (!ask) return null;
    waiting.delete(id);
    publish();
    return ask;
  };

  return {
    /** The one on the screen: the oldest, so a new question never slides under a finger. */
    current: () => waiting.values().next().value?.item ?? null,
    get: (id) => waiting.get(id) ?? null,
    list: () => [...waiting.values()],
    /** `settle({ approved, reason })` runs once: on the owner's answer, or when nobody can give one any more. */
    open(item, { subject, settle }) {
      waiting.set(item.id, { item, subject, settle });
      publish();
    },
    answer: (id, approved) => take(id)?.settle({ approved, reason: approved ? 'approved' : 'declined' }),
    /** The asker no longer waits, so there is nobody to answer. */
    forget: (id) => void take(id),
    closeAll(reason) {
      for (const id of [...waiting.keys()]) take(id)?.settle({ approved: false, reason });
    },
  };
}

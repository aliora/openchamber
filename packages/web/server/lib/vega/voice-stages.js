const DROP_RETRY_MS = 15 * 1000;
const DROP_RETRY_MAX_MS = 5 * 60 * 1000;
const ACCOUNT_RETRY_MS = 10 * 60 * 1000;

/**
 * Which of an ordered list of services does the work now. A failed one is left alone for a while, so the next
 * sentence starts at the one after it: a dropped connection for 15 s, doubling up to 5 minutes, a problem with the
 * account for 10 minutes. Hearing and speech each have their own list.
 *
 * @param {{ title: string, stages: () => { id: string, label: string, missing?: () => string | null, setup?: () => string }[],
 *   onChange?: (status: { stage: string, note: string | null }) => void, now?: () => number }} options
 *   `missing` says in a few words why a stage cannot be used at all, or null. `setup` is what it runs with, such as
 *   its key: a failure counts only until that changes.
 */
export function createVoiceStages({ title, stages: listStages, onChange = () => {}, now = Date.now }) {
  const failures = new Map();

  const missing = (stage) => stage.missing?.() ?? null;
  const failureOf = (stage) => {
    const failure = failures.get(stage.id);
    return failure?.setup === stage.setup?.() ? failure : undefined;
  };
  const paused = (stage) => now() < (failureOf(stage)?.retryAt ?? 0);
  const ready = (stage) => !missing(stage) && !paused(stage);
  const whyNot = (stage) => missing(stage) ?? failureOf(stage)?.reason ?? null;

  const status = () => {
    const stages = listStages();
    // A stage whose pause is over stays the failed one on the screen until it has worked again.
    const active = stages.find((stage) => !missing(stage) && !failureOf(stage)) ?? stages.at(-1);
    const reasons = stages.slice(0, stages.indexOf(active)).map(whyNot).filter(Boolean);
    return { stage: active.id, note: reasons.length > 0 ? `${title}: ${active.label} (${reasons.join(', ')})` : null };
  };
  let shown = status();
  const publish = () => {
    const next = status();
    if (shown.stage === next.stage && shown.note === next.note) return;
    shown = next;
    onChange(next);
  };

  return {
    /**
     * The stage to use, leaving out the ones already tried for this sentence. When none is left, one resting after a
     * dropped connection is asked again rather than losing the sentence.
     */
    pick(tried = new Set()) {
      const left = listStages().filter((stage) => !tried.has(stage.id));
      return left.find(ready) ?? left.find((stage) => !missing(stage) && !failureOf(stage)?.account) ?? null;
    },
    /** A stage by its id, whether or not it rests; null while it cannot be used at all. */
    find: (id) => listStages().find((stage) => stage.id === id && !missing(stage)) ?? null,
    failed(id, error) {
      const stage = listStages().find((candidate) => candidate.id === id);
      const account = Boolean(error.account);
      const drops = account ? 0 : (failureOf(stage)?.drops ?? 0) + 1;
      const wait = account ? ACCOUNT_RETRY_MS : Math.min(DROP_RETRY_MS * 2 ** (drops - 1), DROP_RETRY_MAX_MS);
      failures.set(id, { account, drops, reason: error.reason ?? null, setup: stage.setup?.(), retryAt: now() + wait });
      publish();
    },
    worked(id) {
      failures.delete(id);
      publish();
    },
    status,
  };
}

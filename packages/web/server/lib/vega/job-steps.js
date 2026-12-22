// A step stays at least this long, so a job that calls a tool every moment does not make its card flicker.
export const MIN_STEP_MS = 2000;
// Between two tools the agent only thinks; clearing at once would blink the step off and on.
export const STEP_LINGER_MS = 4000;

const sameStep = (left, right) => left?.kind === right?.kind && left?.detail === right?.detail;

/** The step each running job is on. `publish(jobId, step)` is called when what a card should show changes. */
export function createJobSteps({ publish, now = Date.now, timers = globalThis }) {
  const jobs = new Map();

  const show = (jobId, job, step) => {
    if (sameStep(job.shown, step)) return;
    job.shown = step;
    job.shownAt = now();
    publish(jobId, step);
  };

  const refresh = (jobId) => {
    const job = jobs.get(jobId);
    timers.clearTimeout(job.timer);
    const idle = job.running.size === 0;
    const latest = [...job.running.values()].at(-1) ?? job.latest;
    const settle = () => {
      show(jobId, job, latest);
      if (idle) job.timer = timers.setTimeout(() => show(jobId, job, null), STEP_LINGER_MS);
    };
    const wait = job.shown && !sameStep(job.shown, latest) ? job.shownAt + MIN_STEP_MS - now() : 0;
    if (wait > 0) job.timer = timers.setTimeout(settle, wait);
    else settle();
  };

  return {
    get(jobId) {
      return jobs.get(jobId)?.shown ?? null;
    },

    /** `step` is null for a tool that does not say what it works on; the card then says only that the job runs. */
    started(jobId, toolKey, step) {
      if (!jobs.has(jobId)) jobs.set(jobId, { running: new Map(), latest: null, shown: null, shownAt: 0, timer: null });
      const job = jobs.get(jobId);
      job.running.set(toolKey, step);
      job.latest = step;
      refresh(jobId);
    },

    finished(jobId, toolKey) {
      if (jobs.get(jobId)?.running.delete(toolKey)) refresh(jobId);
    },

    /** The end of a tool can be lost with the host's connection; a new model step proves none is running. */
    allFinished(jobId) {
      const job = jobs.get(jobId);
      if (!job?.running.size) return;
      job.running.clear();
      refresh(jobId);
    },

    clear(jobId) {
      timers.clearTimeout(jobs.get(jobId)?.timer);
      jobs.delete(jobId);
    },

    dispose() {
      for (const jobId of [...jobs.keys()]) this.clear(jobId);
    },
  };
}

import { OWN_WORK_PHRASES, PHRASES, formatPermission, formatQuestion } from './narrator-phrases.js';

const DEFAULT_THRESHOLDS = {
  progressMs: 3500,
  longMs: 15000,
  milestoneGapMs: 30000,
  repeatWindowMs: 300000,
  quietPollMs: 500,
  quietMaxWaitMs: 10000,
  maxEarlyProgress: 2,
};
const OWN_WORK_THRESHOLDS = { progressMs: 10000, longMs: 25000, maxEarlyProgress: 1 };

const LOG_PATTERNS = [/\/var\/log/, /journalctl/, /\.log\b/, /\btail\b/, /docker logs/, /\blogs?\b/];
// Only a command that reads is "looking at logs"; `touch logs/x` merely has the word in its path.
const LOG_READING_COMMAND = /^(tail|cat|less|head|grep|zcat|zgrep|journalctl|docker logs)\b/;
const FILE_TOOLS = new Set(['read', 'grep', 'glob', 'list']);

export const clusterForTool = (toolName, input) => {
  const tool = String(toolName ?? '').toLowerCase();
  const text = JSON.stringify(input ?? '');
  const reads = FILE_TOOLS.has(tool) || (tool === 'bash' && LOG_READING_COMMAND.test(String(input?.command ?? '').trim()));
  if (reads && LOG_PATTERNS.some((pattern) => pattern.test(text))) return 'logs';
  if (tool === 'bash' && /\bssh\b/.test(text)) return 'remote';
  if (FILE_TOOLS.has(tool)) return 'files';
  return 'generic';
};

/**
 * Turns agent events into short spoken Turkish lines. Deterministic: lines come from PHRASES, timing
 * from the thresholds. Progress lines wait for silence and are dropped when it never comes; lines the
 * user must hear (start, question, permission, outcome) go straight to `say`, which queues them.
 */
export function createNarrator({
  now = Date.now,
  setTimeout: schedule = setTimeout,
  clearTimeout: unschedule = clearTimeout,
  say,
  isQuiet,
  random = Math.random,
  thresholds = {},
}) {
  const limits = { ...DEFAULT_THRESHOLDS, ...thresholds };
  const ownWorkLimits = { ...limits, ...OWN_WORK_THRESHOLDS };
  const lastSpokenAt = new Map();
  const requests = new Map();
  const promisedWork = new Set();

  const pick = (cluster, phrases) => {
    const cutoff = now() - limits.repeatWindowMs;
    const fresh = phrases[cluster].filter((text) => (lastSpokenAt.get(text) ?? -Infinity) < cutoff);
    if (fresh.length === 0) return null;
    return fresh[Math.floor(random() * fresh.length)];
  };

  const speak = (text, kind) => {
    lastSpokenAt.set(text, now());
    say(text, { kind });
  };

  const speakFrom = (cluster, kind, phrases = PHRASES) => {
    const text = pick(cluster, phrases);
    if (text) speak(text, kind);
    return text;
  };

  const later = (request, delayMs, fn) => {
    const timer = schedule(() => {
      request.timers.delete(timer);
      fn();
    }, delayMs);
    request.timers.add(timer);
  };

  const whenQuiet = (request, fn, waitedMs = 0) => {
    if (isQuiet()) {
      fn();
      return;
    }
    if (waitedMs >= limits.quietMaxWaitMs) return;
    later(request, limits.quietPollMs, () => whenQuiet(request, fn, waitedMs + limits.quietPollMs));
  };

  const sayLong = (request) => {
    if (!speakFrom('long', 'long', request.phrases)) return;
    request.lastMilestoneAt = now();
    promisedWork.add(request.workId);
  };

  /** Said once for a work, however long the wait for silence was: it is the one line that promises the result. */
  const sayOwnLong = (request) => {
    if (promisedWork.has(request.workId)) return;
    const gapLeftMs = request.lastMilestoneAt + limits.milestoneGapMs - now();
    if (gapLeftMs <= 0 && isQuiet()) sayLong(request);
    else later(request, Math.max(gapLeftMs, limits.quietPollMs), () => sayOwnLong(request));
  };

  const elapsed = (request) => now() - request.startedAt;

  // A missing cluster means "whatever was observed last", read when the line is spoken: the wait for
  // silence can outlast events that arrive meanwhile.
  const sayProgress = (request, cluster) => {
    whenQuiet(request, () => {
      if (request.progressCount >= request.limits.maxEarlyProgress || elapsed(request) >= request.limits.longMs) return;
      const wanted = cluster ?? request.lastCluster ?? 'generic';
      const chosen = wanted === request.lastProgressCluster ? 'generic' : wanted;
      if (chosen === request.lastProgressCluster || !request.phrases[chosen]) return;
      // A "still working" filler proves nothing while the manager is still deciding, and adds nothing once it spoke for the job.
      if (chosen === 'generic' && (request.awaitingManager || request.managerSpoke)) return;
      if (!speakFrom(chosen, 'progress', request.phrases)) return;
      request.progressCount += 1;
      request.lastProgressCluster = chosen;
    });
  };

  const sayMilestone = (request, cluster) => {
    if (now() - request.lastMilestoneAt < limits.milestoneGapMs) return;
    whenQuiet(request, () => {
      if (now() - request.lastMilestoneAt < limits.milestoneGapMs) return;
      if (!speakFrom(cluster, 'milestone', request.phrases)) return;
      request.lastMilestoneAt = now();
      request.lastProgressCluster = cluster;
    });
  };

  const clearTimers = (request) => {
    for (const timer of request.timers) unschedule(timer);
    request.timers.clear();
  };

  const cancel = (requestId) => {
    const request = requests.get(requestId);
    if (!request) return;
    clearTimers(request);
    requests.delete(requestId);
  };

  return {
    /**
     * `acknowledged`: the caller already said its own start line, so the narrator keeps only the later ones.
     * `ownWork`: Vega's own work for a client that shows it; only real steps and, once, that long work goes on are said.
     * `startedAt`: the work began then and the user only comes back to it, so nothing is said about it right away.
     * `workId`: the same for every request about one work, so that its result is promised once.
     */
    requestStarted(requestId, { awaitingManager = false, acknowledged = false, ownWork = false, startedAt, workId = requestId } = {}) {
      cancel(requestId);
      const isResumed = startedAt !== undefined;
      const request = {
        startedAt: startedAt ?? now(),
        workId,
        ownWork,
        phrases: ownWork ? OWN_WORK_PHRASES : PHRASES,
        limits: ownWork ? ownWorkLimits : limits,
        awaitingManager,
        managerSpoke: false,
        timers: new Set(),
        lastCluster: null,
        lastProgressCluster: null,
        progressCount: 0,
        steps: 0,
        lastMilestoneAt: isResumed ? now() : -Infinity,
      };
      requests.set(requestId, request);
      if (!acknowledged) speakFrom('start', 'start');
      if (!isResumed) later(request, request.limits.progressMs, () => sayProgress(request, null));
      later(request, request.limits.longMs, () => {
        if (ownWork) sayOwnLong(request);
        else whenQuiet(request, () => sayLong(request));
      });
    },

    /** The manager decided; a filler skipped while it thought is tried again unless the manager said something itself. */
    managerAnswered(requestId, { spoke }) {
      const request = requests.get(requestId);
      if (!request) return;
      request.awaitingManager = false;
      request.managerSpoke = spoke;
      const missedFirstProgress = elapsed(request) >= limits.progressMs && elapsed(request) < limits.longMs;
      if (!spoke && request.progressCount === 0 && missedFirstProgress) sayProgress(request, null);
    },

    observe(requestId, event) {
      const request = requests.get(requestId);
      if (!request) return;
      // The job now waits for the user: a "still looking" line would be untrue and would talk over the answer.
      if (event.type === 'form') {
        clearTimers(request);
        speak(formatQuestion(event.title), 'question');
        return;
      }
      if (event.type === 'permission') {
        clearTimers(request);
        speak(formatPermission(event), 'permission');
        return;
      }

      let cluster = null;
      if (event.type === 'tool') cluster = clusterForTool(event.toolName, event.input);
      if (event.type === 'step') {
        request.steps += 1;
        if (request.steps >= 2) cluster = 'nextStep';
      }
      if (event.type === 'error') cluster = 'error';
      if (!cluster || (request.ownWork && event.type !== 'tool')) return;
      request.lastCluster = cluster;

      const age = elapsed(request);
      if (request.ownWork) {
        if (!OWN_WORK_PHRASES[cluster] || cluster === request.lastProgressCluster) return;
        if (age >= request.limits.longMs) sayMilestone(request, cluster);
        else if (age >= request.limits.progressMs) sayProgress(request, cluster);
        return;
      }
      if (age >= limits.longMs) {
        if (cluster === 'nextStep' || cluster === 'error') sayMilestone(request, cluster);
        return;
      }
      if (age >= limits.progressMs && request.progressCount > 0 && cluster !== request.lastProgressCluster) {
        sayProgress(request, cluster);
      }
    },

    requestFinished(requestId, { aborted = false, failed = false } = {}) {
      if (!requests.has(requestId)) return;
      cancel(requestId);
      if (aborted) speakFrom('stopped', 'stopped');
      else if (failed) speakFrom('error', 'error');
      else speakFrom('done', 'done');
    },

    cancel,

    dispose() {
      for (const requestId of [...requests.keys()]) cancel(requestId);
    },
  };
}

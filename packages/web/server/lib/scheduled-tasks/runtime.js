import { OpenCode } from '@opencode/client';
import { DateTime } from 'luxon';
import { CronExpressionParser } from 'cron-parser';
import { expandSnippets } from '../opencode/snippets.js';
import { buildGoalIntroText, createSessionGoal } from '../session-goal/create.js';
import { discoverLoops } from './loops.js';
import { assertOpenCodeApiResponse } from '../opencode/prompt-response.js';
import { createExistingSessionTasks } from './existing-session.js';
import { createSettledOutcomeReader, watchTurnEnd } from './turn-end.js';

const DEFAULT_GLOBAL_CONCURRENCY = 4;
const DEFAULT_PROJECT_CONCURRENCY = 2;
const DEFAULT_MAX_RUN_MS = 30 * 60 * 1000;
const JITTER_MAX_MS = 2_000;
const TASK_TITLE_MAX_LENGTH = 120;
const TASK_DUE_SLACK_MS = 5_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const LOAD_RETRY_MIN_MS = 5_000;
const LOAD_RETRY_MAX_MS = 60_000;
// Long enough for a fired timer's claim, in this process or another one
// sharing the config, to wait out the project lock, so a slot being claimed
// right now is never reported as missed.
const MISSED_GRACE_MS = 60_000;
// A task that runs more often than this misses a run on every restart; only a
// gap at least this long is worth reporting for it.
const MISSED_NOTICE_MIN_MS = 60 * 60 * 1000;
const MISSED_COUNT_LIMIT = 10_000;

const buildTaskKey = (projectID, taskID) => `${projectID}:${taskID}`;

const parseTimeParts = (time) => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(typeof time === 'string' ? time : '');
  if (!match) {
    return null;
  }
  return {
    hour: Number(match[1]),
    minute: Number(match[2]),
  };
};

const applyTimeToDate = (baseDateTime, time) => {
  const parsed = parseTimeParts(time);
  if (!parsed) {
    return null;
  }
  return baseDateTime.set({
    hour: parsed.hour,
    minute: parsed.minute,
    second: 0,
    millisecond: 0,
  });
};

const resolveScheduleTimes = (schedule) => {
  const times = [];
  if (Array.isArray(schedule?.times)) {
    for (const candidate of schedule.times) {
      if (typeof candidate === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(candidate)) {
        times.push(candidate);
      }
    }
  }
  if (times.length === 0 && typeof schedule?.time === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(schedule.time)) {
    times.push(schedule.time);
  }
  return Array.from(new Set(times)).sort((a, b) => a.localeCompare(b));
};

const weekdayAsZeroBased = (dateTime) => {
  if (!dateTime || typeof dateTime.weekday !== 'number') {
    return null;
  }
  return dateTime.weekday % 7;
};

const safeErrorMessage = (error, maxLength = 2_000) => {
  const raw = error instanceof Error
    ? (error.message || String(error))
    : String(error ?? 'Unknown error');
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Unknown error';
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
};

export const parseScheduledCommandPrompt = (prompt) => {
  if (typeof prompt !== 'string') {
    return null;
  }

  const trimmed = prompt.trim();
  if (!trimmed.startsWith('/')) {
    return null;
  }

  const firstLine = trimmed.split(/\r?\n/, 1)[0] || '';
  const [head, ...tail] = firstLine.split(/\s+/);
  const commandName = (head || '').slice(1).trim();
  if (!commandName) {
    return null;
  }

  return {
    command: commandName,
    arguments: tail.join(' ').trim(),
  };
};

export const expandCommandGoalObjective = (template, argumentsText) => {
  if (typeof template !== 'string' || !template.trim()) {
    return null;
  }

  const rawArguments = String(argumentsText ?? '');
  if (template.includes('$ARGUMENTS')) {
    return template.replaceAll('$ARGUMENTS', rawArguments);
  }

  const positions = [...template.matchAll(/\$(\d+)/g)].map((match) => Number(match[1]));
  if (positions.length > 0) {
    const parsedArguments = [...rawArguments.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)]
      .map((match) => match[1] ?? match[2] ?? match[3] ?? '');
    const lastPosition = Math.max(...positions);
    return template.replace(/\$(\d+)/g, (_match, value) => {
      const position = Number(value);
      return position === lastPosition
        ? parsedArguments.slice(position - 1).join(' ')
        : (parsedArguments[position - 1] ?? '');
    });
  }

  return rawArguments ? `${template}\n\n${rawArguments}` : template;
};

export const computeNextRunAt = (task, nowMs = Date.now()) => {
  if (!task?.enabled) {
    return null;
  }

  const schedule = task.schedule;
  if (!schedule || typeof schedule !== 'object') {
    return null;
  }

  const zone = typeof schedule.timezone === 'string' && schedule.timezone.trim().length > 0
    ? schedule.timezone.trim()
    : DateTime.local().zoneName;

  const now = DateTime.fromMillis(nowMs, { zone });
  if (!now.isValid) {
    return null;
  }

  if (schedule.kind === 'daily') {
    const times = resolveScheduleTimes(schedule);
    if (times.length === 0) {
      return null;
    }
    const minAllowed = now.plus({ milliseconds: TASK_DUE_SLACK_MS });

    for (const time of times) {
      const candidateToday = applyTimeToDate(now, time);
      if (!candidateToday || !candidateToday.isValid) {
        continue;
      }
      if (candidateToday > minAllowed) {
        return candidateToday.toMillis();
      }
    }

    const tomorrow = now.plus({ days: 1 });
    const firstTomorrow = applyTimeToDate(tomorrow, times[0]);
    return firstTomorrow?.isValid ? firstTomorrow.toMillis() : null;
  }

  if (schedule.kind === 'weekly') {
    if (!Array.isArray(schedule.weekdays) || schedule.weekdays.length === 0) {
      return null;
    }
    const times = resolveScheduleTimes(schedule);
    if (times.length === 0) {
      return null;
    }
    const weekdaysSet = new Set(schedule.weekdays);
    const minAllowed = now.plus({ milliseconds: TASK_DUE_SLACK_MS });

    for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
      const dayCandidate = now.plus({ days: dayOffset });
      const zeroBasedWeekday = weekdayAsZeroBased(dayCandidate);
      if (zeroBasedWeekday === null || !weekdaysSet.has(zeroBasedWeekday)) {
        continue;
      }
      for (const time of times) {
        const withTime = applyTimeToDate(dayCandidate, time);
        if (!withTime || !withTime.isValid) {
          continue;
        }
        if (withTime > minAllowed) {
          return withTime.toMillis();
        }
      }
    }
    return null;
  }

  if (schedule.kind === 'once') {
    if (typeof schedule.date !== 'string' || typeof schedule.time !== 'string') {
      return null;
    }

    const parsed = DateTime.fromFormat(
      `${schedule.date} ${schedule.time}`,
      'yyyy-LL-dd HH:mm',
      { zone },
    );
    if (!parsed.isValid) {
      return null;
    }

    const minAllowed = now.plus({ milliseconds: TASK_DUE_SLACK_MS });
    if (parsed <= minAllowed) {
      return null;
    }

    return parsed.toMillis();
  }

  if (schedule.kind === 'cron') {
    try {
      const iterator = CronExpressionParser.parse(schedule.cron, {
        tz: zone,
        currentDate: new Date(nowMs),
      });
      return iterator.next().getTime();
    } catch {
      return null;
    }
  }

  return null;
};

export const formatScheduledSessionTitle = (task, nowMs = Date.now()) => {
  const timezone = typeof task?.schedule?.timezone === 'string' && task.schedule.timezone.trim().length > 0
    ? task.schedule.timezone.trim()
    : DateTime.local().zoneName;
  const stamp = DateTime.fromMillis(nowMs, { zone: timezone }).toFormat('yyyy-LL-dd HH:mm');
  const taskName = typeof task?.name === 'string' && task.name.trim().length > 0
    ? task.name.trim()
    : 'Scheduled task';
  const suffix = ` ${stamp}`;
  const maxTaskNameLength = Math.max(1, TASK_TITLE_MAX_LENGTH - suffix.length);
  const trimmedName = taskName.length > maxTaskNameLength
    ? taskName.slice(0, maxTaskNameLength)
    : taskName;
  return `${trimmedName}${suffix}`;
};

export const createScheduledTasksRuntime = (deps) => {
  const {
    projectConfigRuntime,
    listProjects,
    buildOpenCodeUrl,
    getOpenCodeAuthHeaders,
    waitForOpenCodeReady,
    emitTaskRunEvent,
    setSessionAutoAccept,
    sessionKnowledgeRuntime = null,
    // The goal record lives in OpenChamber's metadata store (OpenCode 2.x takes
    // session metadata only at create time); without it goal mode cannot run.
    persistSessionGoal = null,
    markSessionScheduled = null,
    // Chats scope (see chats-scope.js): scheduled like a project, but each run
    // opens a new chat directory and loop files are not discovered for it.
    chatsScope = null,
    // The session defaults a task with `useDefaults` runs on:
    // `(projectID) => { providerID, modelID, variant, agent }`, any of them null.
    readSessionDefaults = null,
    messageQueueRuntime,
    // The server's global event hub: a run lasts until its session's turn
    // ends (`turn-end.js`). Without it a run ends when the prompt is sent.
    globalEventHub = null,
    resolvePrimaryWorktreeRoot,
    isSessionArchived,
    logger = console,
    maxGlobalConcurrency = DEFAULT_GLOBAL_CONCURRENCY,
    maxProjectConcurrency = DEFAULT_PROJECT_CONCURRENCY,
    maxRunDurationMs = DEFAULT_MAX_RUN_MS,
  } = deps;

  // Every OpenCode route lives under /api in v2 and the client appends it, so
  // the client only wants the origin. Directory scoping is a request header.
  const openCodeOrigin = () => new URL(buildOpenCodeUrl('/api/info', '')).origin;
  const createScopedClient = (directory) => OpenCode.make({
    baseUrl: openCodeOrigin(),
    headers: {
      ...getOpenCodeAuthHeaders(),
      ...(directory ? { 'x-opencode-directory': encodeURIComponent(directory) } : {}),
    },
    fetch: async (...args) => {
      const response = await fetch(...args);
      assertOpenCodeApiResponse(response);
      return response;
    },
  });

  const existingSessionTasks = messageQueueRuntime ? createExistingSessionTasks({
    projectConfigRuntime, messageQueueRuntime, createClient: createScopedClient,
    listProjects, chatsScope, resolvePrimaryWorktreeRoot, isSessionArchived, emitTaskRunEvent,
  }) : null;

  // A pinned task runs on what it stores; one that follows the session
  // defaults reads them now, so changing a default reaches it on its next run.
  const resolveRunSelection = async (projectID, task) => {
    const execution = task.execution;
    if (!execution.useDefaults) {
      return {
        providerID: execution.providerID ?? null,
        modelID: execution.modelID ?? null,
        variant: execution.variant ?? null,
        agent: execution.agent ?? null,
      };
    }
    try {
      const defaults = typeof readSessionDefaults === 'function' ? await readSessionDefaults(projectID) : null;
      return {
        providerID: defaults?.providerID ?? null,
        modelID: defaults?.modelID ?? null,
        variant: defaults?.variant ?? null,
        agent: defaults?.agent ?? null,
      };
    } catch (error) {
      logger.warn?.('[scheduled-tasks] session defaults unavailable, using OpenCode defaults:', error?.message ?? error);
      return { providerID: null, modelID: null, variant: null, agent: null };
    }
  };

  let started = false;
  const tasksByProject = new Map();
  const projectPathByID = new Map();
  const timersByTaskKey = new Map();
  const armedRunAtByTaskKey = new Map();
  const missedRecheckTimers = new Map();
  const loadFailures = new Map();
  let loadRetryTimer = null;
  let lastLoadAt = null;
  const queuedTaskKeys = new Set();
  const runningTaskKeys = new Set();
  const runningCountByProject = new Map();
  let runningGlobalCount = 0;
  const queue = [];

  const clearTimerForKey = (taskKey) => {
    const timer = timersByTaskKey.get(taskKey);
    if (timer) {
      clearTimeout(timer);
      timersByTaskKey.delete(taskKey);
    }
    armedRunAtByTaskKey.delete(taskKey);
  };

  const clearProjectTimers = (projectID) => {
    const tasks = tasksByProject.get(projectID);
    if (!tasks) {
      return;
    }
    for (const task of tasks.values()) {
      clearTimerForKey(buildTaskKey(projectID, task.id));
      queuedTaskKeys.delete(buildTaskKey(projectID, task.id));
    }
  };

  // Timers of tasks that are still there stay armed: syncTaskSchedule
  // re-arms one only when its slot changes, so a sync never opens a window
  // in which a due task has no timer.
  const setProjectTasks = (projectID, tasks) => {
    const taskMap = new Map();
    for (const task of tasks) {
      taskMap.set(task.id, task);
    }
    for (const taskID of tasksByProject.get(projectID)?.keys() ?? []) {
      if (!taskMap.has(taskID)) {
        clearTimerForKey(buildTaskKey(projectID, taskID));
        queuedTaskKeys.delete(buildTaskKey(projectID, taskID));
      }
    }
    tasksByProject.set(projectID, taskMap);
  };

  const scheduleTask = (projectID, taskID, nextRunAt) => {
    const taskKey = buildTaskKey(projectID, taskID);
    clearTimerForKey(taskKey);

    if (!started) {
      return;
    }

    if (!Number.isFinite(nextRunAt) || nextRunAt <= 0) {
      return;
    }

    const delayBase = Math.max(0, Math.round(nextRunAt - Date.now()));
    const jitter = Math.floor(Math.random() * (JITTER_MAX_MS + 1));
    const delay = delayBase + jitter;
    const boundedDelay = Math.min(delay, MAX_TIMER_DELAY_MS);

    const timer = setTimeout(async () => {
      if (delay > MAX_TIMER_DELAY_MS) {
        scheduleTask(projectID, taskID, nextRunAt);
        return;
      }

      clearTimerForKey(taskKey);
      const taskMap = tasksByProject.get(projectID);
      const task = taskMap?.get(taskID);
      if (!task || !task.enabled) {
        return;
      }
      queueTaskRun(projectID, taskID, 'scheduled', nextRunAt);
      pumpQueue();
    }, boundedDelay);

    timersByTaskKey.set(taskKey, timer);
    armedRunAtByTaskKey.set(taskKey, nextRunAt);
  };

  const updateInMemoryTask = (projectID, nextTask) => {
    if (!nextTask) {
      return;
    }
    const taskMap = tasksByProject.get(projectID);
    if (!taskMap) {
      return;
    }
    taskMap.set(nextTask.id, nextTask);
  };

  const isOccurrenceOf = (task, runAt) => Number.isFinite(runAt)
    && computeNextRunAt(task, runAt - TASK_DUE_SLACK_MS - 1) === runAt;

  // A one-time slot that passed without being claimed.
  const missedOnceSlot = (projectID, task, nowMs) => {
    if (!task.enabled || task.schedule?.kind !== 'once') return null;
    const taskKey = buildTaskKey(projectID, task.id);
    if (queuedTaskKeys.has(taskKey) || runningTaskKeys.has(taskKey) || task.state?.lastStatus === 'running') return null;
    // From the epoch, the next run of a once schedule is its slot.
    const slot = computeNextRunAt(task, 0);
    if (!Number.isFinite(slot) || slot > nowMs) return null;
    const lastScheduledFor = task.state?.lastScheduledFor;
    if (Number.isFinite(lastScheduledFor) && Math.abs(lastScheduledFor - slot) <= TASK_DUE_SLACK_MS) return null;
    return slot;
  };

  const recordMissedOnce = async (projectID, task, slot) => {
    const { date, time, timezone } = task.schedule;
    const result = await projectConfigRuntime.updateScheduledTaskStateIf(
      projectID,
      task.id,
      (candidate) => candidate.enabled
        && candidate.state?.lastStatus !== 'running'
        && !(Number.isFinite(candidate.state?.lastScheduledFor)
          && Math.abs(candidate.state.lastScheduledFor - slot) <= TASK_DUE_SLACK_MS),
      {
        lastStatus: 'error',
        lastError: `Missed: the one-time run at ${date} ${time} (${timezone}) did not start. One-time tasks are never run late; run it manually if it is still needed.`,
        lastScheduledFor: slot,
        nextRunAt: undefined,
      },
    );
    if (result.updated) {
      updateInMemoryTask(projectID, result.task);
      logger.warn?.('[ScheduledTasks] one-time task missed its slot', { projectID, taskID: task.id, slot: new Date(slot).toISOString() });
    }
  };

  // Recurring runs whose slots passed with nobody to claim them (the server
  // was down or the project had not loaded), counted from the stored
  // nextRunAt while it is still an occurrence of the schedule.
  const missedRecurringRuns = (projectID, task, nowMs) => {
    if (!task.enabled || !task.schedule || task.schedule.kind === 'once') return null;
    const taskKey = buildTaskKey(projectID, task.id);
    if (queuedTaskKeys.has(taskKey) || runningTaskKeys.has(taskKey) || task.state?.lastStatus === 'running') return null;
    const first = task.state?.nextRunAt;
    if (!isOccurrenceOf(task, first) || first > nowMs) return null;
    const lastScheduledFor = task.state?.lastScheduledFor;
    if (Number.isFinite(lastScheduledFor) && Math.abs(lastScheduledFor - first) <= TASK_DUE_SLACK_MS) return null;
    const period = computeNextRunAt(task, first) - first;
    if (period < MISSED_NOTICE_MIN_MS && nowMs - first < MISSED_NOTICE_MIN_MS) return null;
    let last = first;
    let count = 1;
    for (let next = computeNextRunAt(task, last); Number.isFinite(next) && next <= nowMs && count < MISSED_COUNT_LIMIT; next = computeNextRunAt(task, last)) {
      last = next;
      count += 1;
    }
    return { first, last, count };
  };

  const recordMissedRecurring = async (projectID, task, { first, last, count }, nextRunAt) => {
    const zone = task.schedule.timezone || DateTime.local().zoneName;
    const format = (ms) => DateTime.fromMillis(ms, { zone }).toFormat('yyyy-LL-dd HH:mm');
    const runs = count >= MISSED_COUNT_LIMIT ? `at least ${count} scheduled runs` : `${count} scheduled run${count === 1 ? '' : 's'}`;
    const span = count === 1 ? `at ${format(first)}` : `from ${format(first)} to ${format(last)}`;
    const next = Number.isFinite(nextRunAt) ? `the next run is at ${format(nextRunAt)}` : 'there is no next run';
    const result = await projectConfigRuntime.updateScheduledTaskStateIf(
      projectID,
      task.id,
      (candidate) => candidate.enabled
        && candidate.state?.lastStatus !== 'running'
        && candidate.state?.nextRunAt === first,
      {
        lastStatus: 'error',
        lastError: `Missed: ${runs} ${span} (${zone}) did not start. Missed runs are never run late; ${next}.`,
        lastScheduledFor: last,
        nextRunAt,
      },
    );
    if (result.updated) {
      updateInMemoryTask(projectID, result.task);
      logger.warn?.('[ScheduledTasks] recurring task missed runs', {
        projectID,
        taskID: task.id,
        count,
        first: new Date(first).toISOString(),
        last: new Date(last).toISOString(),
      });
    }
  };

  const scheduleMissedRecheck = (projectID, at) => {
    if (!started || missedRecheckTimers.has(projectID)) return;
    const timer = setTimeout(() => {
      missedRecheckTimers.delete(projectID);
      void syncProject(projectID).catch((error) => {
        logger.warn?.('[ScheduledTasks] missed-run recheck failed', { projectID, error: safeErrorMessage(error) });
        scheduleMissedRecheck(projectID, Date.now() + MISSED_GRACE_MS);
      });
    }, Math.max(0, at - Date.now()) + 1_000);
    timer.unref?.();
    missedRecheckTimers.set(projectID, timer);
  };

  const syncTaskSchedule = async (projectID, task) => {
    if (!task) {
      return;
    }
    const now = Date.now();
    const taskKey = buildTaskKey(projectID, task.id);
    const storedRunAt = task.state?.nextRunAt;
    const computed = computeNextRunAt(task, now);
    // A stored slot that is still the schedule's next occurrence is kept while
    // it is ahead or its timer is waiting out the jitter: recomputing it
    // within TASK_DUE_SLACK_MS of the slot would skip to the one after.
    const keepStored = isOccurrenceOf(task, storedRunAt)
      && (storedRunAt > now || armedRunAtByTaskKey.get(taskKey) === storedRunAt)
      && !(Number.isFinite(computed) && computed < storedRunAt);
    const nextRunAt = keepStored ? storedRunAt : (Number.isFinite(computed) ? computed : undefined);

    if (armedRunAtByTaskKey.get(taskKey) !== nextRunAt) {
      if (nextRunAt === undefined) clearTimerForKey(taskKey);
      else scheduleTask(projectID, task.id, nextRunAt);
    }

    const missedSlot = missedOnceSlot(projectID, task, now);
    const missedRuns = missedSlot === null ? missedRecurringRuns(projectID, task, now) : null;
    const missedFrom = missedSlot ?? missedRuns?.first;
    if (missedFrom !== undefined) {
      // A process that just started (this one or another sharing the config)
      // may still claim the slot: leave the task as stored, so neither its
      // claim nor the later count is disturbed, and look again after the grace.
      if (missedFrom > now - MISSED_GRACE_MS) {
        scheduleMissedRecheck(projectID, missedFrom + MISSED_GRACE_MS);
      } else if (missedSlot !== null) {
        await recordMissedOnce(projectID, task, missedSlot);
      } else {
        await recordMissedRecurring(projectID, task, missedRuns, nextRunAt);
      }
      return;
    }
    if (nextRunAt === storedRunAt) {
      return;
    }
    const result = await projectConfigRuntime.updateScheduledTaskState(projectID, task.id, {
      nextRunAt,
      updatedAt: Date.now(),
    });
    if (result.task) {
      updateInMemoryTask(projectID, result.task);
    }
  };

  const isChatsScope = (projectID) => Boolean(chatsScope) && projectID === chatsScope.id;

  const listScopes = async () => {
    const projects = await listProjects();
    if (!chatsScope || projects.some((project) => project?.id === chatsScope.id)) {
      return projects;
    }
    return [...projects, { id: chatsScope.id, path: chatsScope.root }];
  };

  const ensureProjectPath = async (projectID) => {
    if (projectPathByID.has(projectID)) {
      return projectPathByID.get(projectID) || null;
    }

    try {
      const projects = await listScopes();
      const project = projects.find((item) => item?.id === projectID && item?.path);
      if (project?.path) {
        projectPathByID.set(projectID, project.path);
        return project.path;
      }
    } catch {
    }

    return null;
  };

  const syncProject = async (projectID) => {
    await ensureProjectPath(projectID);
    const projectPath = projectPathByID.get(projectID) || null;

    let tasks;
    // The chats root is not a repository: user-scope loops already run once
    // per project, and discovering them here would add one more run each.
    if (projectPath && !isChatsScope(projectID)) {
      // Reconcile `.agents/loops` definitions with the persisted task list:
      // loop files are authoritative while present, removed files unschedule
      // their task, and runtime state is preserved (see loops.js).
      const loops = await discoverLoops(projectPath);
      tasks = await projectConfigRuntime.reconcileLoopTasks(projectID, loops);
    } else {
      tasks = await projectConfigRuntime.listScheduledTasks(projectID);
    }

    setProjectTasks(projectID, tasks);

    for (const task of tasks) {
      await syncTaskSchedule(projectID, task);
    }
    if (loadFailures.delete(projectID)) {
      logger.info?.('[ScheduledTasks] project tasks loaded after earlier failure', { projectID });
      if (loadFailures.size === 0) lastLoadAt = Date.now();
    }

    return tasks;
  };

  const recordLoadFailure = (projectID, error) => {
    const previous = loadFailures.get(projectID);
    loadFailures.set(projectID, {
      projectID,
      error: safeErrorMessage(error),
      since: previous?.since ?? Date.now(),
      attempts: (previous?.attempts ?? 0) + 1,
    });
  };

  // A project whose tasks failed to load has no timers at all, so nothing
  // would ever run for it again; keep retrying until it loads.
  const scheduleLoadRetry = () => {
    if (loadRetryTimer) {
      clearTimeout(loadRetryTimer);
      loadRetryTimer = null;
    }
    if (!started || loadFailures.size === 0) {
      return;
    }
    const attempts = Math.max(...Array.from(loadFailures.values(), (failure) => failure.attempts));
    const delay = Math.min(LOAD_RETRY_MAX_MS, LOAD_RETRY_MIN_MS * 2 ** (attempts - 1));
    for (const failure of loadFailures.values()) {
      logger.error?.('[ScheduledTasks] failed to load project tasks; retrying', { ...failure, retryInMs: delay });
    }
    loadRetryTimer = setTimeout(() => {
      loadRetryTimer = null;
      void syncAllProjects();
    }, delay);
    loadRetryTimer.unref?.();
  };

  const syncAllProjects = async () => {
    let projects;
    try {
      projects = await listScopes();
    } catch (error) {
      recordLoadFailure(null, error);
      scheduleLoadRetry();
      return;
    }
    loadFailures.delete(null);
    const activeProjectIDs = new Set();
    projectPathByID.clear();
    for (const project of projects) {
      if (!project?.id || !project?.path) {
        continue;
      }
      activeProjectIDs.add(project.id);
      projectPathByID.set(project.id, project.path);
    }

    for (const existingProjectID of Array.from(tasksByProject.keys())) {
      if (!activeProjectIDs.has(existingProjectID)) {
        clearProjectTimers(existingProjectID);
        tasksByProject.delete(existingProjectID);
      }
    }
    for (const failedProjectID of Array.from(loadFailures.keys())) {
      if (!activeProjectIDs.has(failedProjectID)) loadFailures.delete(failedProjectID);
    }

    for (const projectID of activeProjectIDs) {
      try {
        await syncProject(projectID);
      } catch (error) {
        // One project's config being unusable (a broken file, a lock timeout)
        // must not keep every other project's tasks from being scheduled.
        recordLoadFailure(projectID, error);
      }
    }
    if (loadFailures.size === 0) lastLoadAt = Date.now();
    scheduleLoadRetry();
  };

  const queueTaskRun = (projectID, taskID, reason, scheduledFor) => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (queuedTaskKeys.has(taskKey) || runningTaskKeys.has(taskKey)) {
      return;
    }
    queuedTaskKeys.add(taskKey);
    queue.push({
      projectID,
      taskID,
      reason,
      ...(Number.isFinite(scheduledFor) ? { scheduledFor } : {}),
    });
  };

  const canRunTask = (projectID) => {
    if (runningGlobalCount >= maxGlobalConcurrency) {
      return false;
    }
    const projectRunning = runningCountByProject.get(projectID) || 0;
    return projectRunning < maxProjectConcurrency;
  };

  // Never fails the run (`sync` does not throw): a task that executes without
  // its background is a lesser loss than a task that does not execute.
  const syncKnowledge = (sessionID, projectPath) => (sessionKnowledgeRuntime
    ? sessionKnowledgeRuntime.sync(sessionID, projectPath)
    : Promise.resolve(false));

  const runPrompt = async ({ client, sessionID, projectPath, task }) => {
    await syncKnowledge(sessionID, projectPath);

    // A v2 prompt carries a single authored text. The goal briefing therefore
    // travels as a synthetic message sent first, so the model still reads the
    // prompt against it exactly as before. A synthetic message schedules
    // execution unless `resume: false`: without it the model would start on
    // the briefing alone, before the task arrived.
    if (task.execution.goalEnabled) {
      await client.session.synthetic({ sessionID, text: buildGoalIntroText(task.execution.goalTokenBudget), resume: false });
    }

    await client.session.prompt({
      sessionID,
      text: expandSnippets(task.execution.prompt, projectPath),
      metadata: { openchamber: { origin: { via: { app: 'schedule' } } } },
    });
  };

  const resolveScheduledCommand = async ({ client, projectPath, task }) => {
    const parsed = parseScheduledCommandPrompt(task?.execution?.prompt);
    if (!parsed) {
      return null;
    }

    let commands = [];
    try {
      const response = await client.command.list({ location: { directory: projectPath } });
      commands = Array.isArray(response?.data) ? response.data : [];
    } catch {
      return null;
    }

    // v2 CommandInfo carries no template, so a goal objective distilled from
    // the command body is no longer available; the goal falls back to the
    // prompt text, which expandCommandGoalObjective already handles.
    const command = commands.find((candidate) => candidate?.name === parsed.command);
    return command ? { ...parsed, template: command.template } : null;
  };

  const runScheduledCommand = async ({ client, sessionID, projectPath, command }) => {
    await syncKnowledge(sessionID, projectPath);
    // Agent, model and variant are session properties in v2 and were already
    // set when the run created the session; the command body only carries text.
    await client.session.command({
      sessionID,
      // OpenCode 2.0.8 renamed the command body field `command` to `name`.
      name: command.command,
      text: command.arguments,
    });
  };

  const setSessionAccount = async ({ baseUrl, authHeaders, sessionID, accountId }) => {
    const response = await fetch(`${baseUrl}/api/session/${encodeURIComponent(sessionID)}/account`, {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ accountId }),
    });
    if (response.ok) return;
    const body = await response.json().catch(() => null);
    throw new Error(body?.message || body?.error || `account ${accountId} was refused (${response.status})`);
  };

  const setSessionPermissionMode = async ({ baseUrl, authHeaders, sessionID, permissionMode }) => {
    const response = await fetch(`${baseUrl}/api/session/${encodeURIComponent(sessionID)}`, {
      method: 'PATCH',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ permissionMode }),
    });
    if (response.ok) return;
    const body = await response.json().catch(() => null);
    throw new Error(body?.message || body?.error || `permission mode ${permissionMode} was refused (${response.status})`);
  };

  const runTaskWithWatchdog = async (projectID, task, reason, onSessionCreated, signal) => {
    const startedAt = Date.now();
    const title = formatScheduledSessionTitle(task, startedAt);
    const projectPath = projectPathByID.get(projectID);
    if (!projectPath) {
      throw new Error('project path is unavailable');
    }

    if (typeof waitForOpenCodeReady === 'function') {
      await waitForOpenCodeReady(10_000, 250);
    }

    // A chats-scope run is a new chat, so it gets its own directory the way a
    // chat started from the UI does; a project run works in the project.
    const directory = isChatsScope(projectID)
      ? await chatsScope.createChatDirectory(new Date(startedAt))
      : projectPath;

    const baseUrl = openCodeOrigin();
    const authHeaders = getOpenCodeAuthHeaders();
    const client = createScopedClient(directory);
    const selection = await resolveRunSelection(projectID, task);

    // Agent, model and variant belong to the session in v2: a scheduled run
    // fixes them here instead of repeating them on every prompt.
    // Marks a run of a task, so it stays out of In work: nobody sent it. A
    // task that does not notify silences every notification of its sessions.
    const runMarker = { kind: 'scheduled', ...(task.notify === false ? { notify: false } : {}) };
    let sessionID;
    try {
      const session = await client.session.create({
        title,
        location: { directory },
        metadata: { openchamber: runMarker },
        // No model or agent at all: OpenCode picks its own default.
        ...(selection.providerID && selection.modelID ? {
          model: {
            providerID: selection.providerID,
            id: selection.modelID,
            ...(selection.variant ? { variant: selection.variant } : {}),
          },
        } : {}),
        ...(selection.agent ? { agent: selection.agent } : {}),
      });
      sessionID = session?.id;
      if (!sessionID) {
        throw new Error('failed to create session');
      }
    } catch (error) {
      if (directory !== projectPath) {
        await chatsScope.discardChatDirectory(directory);
      }
      throw error;
    }

    await markSessionScheduled?.(sessionID, directory, runMarker);

    // Before the event, so a UI refreshing on it already sees the session.
    await onSessionCreated?.(sessionID);

    try {
      emitTaskRunEvent?.({
        projectID,
        taskID: task.id,
        ranAt: startedAt,
        status: 'running',
        sessionID,
      });
    } catch {
    }

    if (task.execution.permissionMode) {
      await setSessionPermissionMode({ baseUrl, authHeaders, sessionID, permissionMode: task.execution.permissionMode });
    }

    if (task.execution.accountId && selection.providerID === task.execution.providerID) {
      await setSessionAccount({ baseUrl, authHeaders, sessionID, accountId: task.execution.accountId });
    }

    if (task.execution.permissionAutoAccept && typeof setSessionAutoAccept === 'function') {
      // Enroll before the prompt goes out so the very first permission request
      // is already auto-approved. Enrollment failure must not kill the run —
      // the task still executes, permissions just wait for the user.
      try {
        await setSessionAutoAccept(sessionID, true, directory);
      } catch (error) {
        logger.warn?.('[scheduled-tasks] failed to enable permission auto-accept for session', sessionID, error?.message ?? error);
      }
    }

    const scheduledCommand = await resolveScheduledCommand({ client, projectPath: directory, task });

    if (task.execution.goalEnabled) {
      const commandObjective = scheduledCommand
        ? expandCommandGoalObjective(scheduledCommand.template, scheduledCommand.arguments)
        : null;
      await createSessionGoal({
        baseUrl,
        authHeaders,
        persistSessionGoal,
        sessionID,
        directory,
        objective: commandObjective ?? expandSnippets(task.execution.prompt, directory),
        tokenBudget: task.execution.goalTokenBudget,
        providerID: selection.providerID ?? undefined,
        modelID: selection.modelID ?? undefined,
        onWarning: (message, error) => console.warn(`[scheduled-tasks] ${message}:`, error?.message || error),
      });
    }

    // Watched before the prompt goes out, so a turn that ends at once is seen.
    const turn = globalEventHub ? watchTurnEnd({
      globalEventHub,
      sessionID,
      readSettledOutcome: createSettledOutcomeReader({ baseUrl, authHeaders }),
      signal,
      logger,
    }) : null;
    try {
      if (scheduledCommand) {
        await runScheduledCommand({ client, sessionID, projectPath: directory, command: scheduledCommand });
      } else {
        await runPrompt({ client, sessionID, projectPath: directory, task });
      }
      await turn?.ended;
    } finally {
      turn?.stop();
    }

    const finishedAt = Date.now();
    return {
      sessionID,
      directory,
      durationMs: Math.max(0, finishedAt - startedAt),
      reason,
      startedAt,
      finishedAt,
    };
  };

  const releaseRunningSlot = (projectID, taskKey) => {
    runningTaskKeys.delete(taskKey);
    runningGlobalCount = Math.max(0, runningGlobalCount - 1);
    const nextProjectCount = Math.max(0, (runningCountByProject.get(projectID) || 1) - 1);
    if (nextProjectCount === 0) {
      runningCountByProject.delete(projectID);
    } else {
      runningCountByProject.set(projectID, nextProjectCount);
    }
  };

  /**
   * Arm a timer only for a future occurrence. Scheduling a past nextRunAt
   * (delay 0 + jitter) re-enters the claim path immediately and can spin —
   * especially for once tasks where the claim cannot advance nextRunAt.
   */
  const scheduleFutureRun = (projectID, taskID, nextRunAt, fromMs = Date.now()) => {
    if (!Number.isFinite(nextRunAt)) {
      return false;
    }
    const base = Number.isFinite(fromMs) ? fromMs : Date.now();
    if (nextRunAt <= base) {
      return false;
    }
    scheduleTask(projectID, taskID, nextRunAt);
    return true;
  };

  const rearmFromTaskOrCompute = (projectID, taskID, fallbackTask, fromMs) => {
    const latest = (tasksByProject.get(projectID)?.get(taskID)) || fallbackTask;
    if (!latest?.enabled) {
      return;
    }
    const base = Number.isFinite(fromMs) ? fromMs : Date.now();
    const persistedNext = latest.state?.nextRunAt;
    // Prefer a still-future persisted slot; never re-arm a past occurrence
    // (that created silent once-task loser loops and claim-failed retry spam).
    if (scheduleFutureRun(projectID, taskID, persistedNext, base)) {
      return;
    }
    const computedNext = computeNextRunAt(latest, base);
    scheduleFutureRun(projectID, taskID, computedNext, base);
  };

  const runTask = async (projectID, taskID, reason, scheduledFor) => {
    const taskMap = tasksByProject.get(projectID);
    const task = taskMap?.get(taskID);
    // Manual runNow runs paused tasks too; only scheduled dispatches skip them.
    if (!task || (reason !== 'manual' && !task.enabled)) {
      return { ok: false, skipped: true };
    }

    if (task.targetSessionId) {
      if (!existingSessionTasks) return { ok: false, error: 'Existing-session scheduling is unavailable', statusCode: 503 };
      const nextRunAt = computeNextRunAt(task, Math.max(Date.now(), (scheduledFor ?? 0) + 1));
      const result = await existingSessionTasks.run(projectID, task, reason, scheduledFor, nextRunAt);
      if (reason === 'scheduled') {
        if (task.schedule.kind === 'once' && result.task && !result.skipped) {
          try {
            const consumed = await projectConfigRuntime.upsertScheduledTask(projectID, { ...result.task, enabled: false });
            updateInMemoryTask(projectID, consumed.task);
          } catch (consumeError) {
            logger.warn?.('[ScheduledTasks] failed to consume one-time task', {
              projectID,
              taskID,
              error: safeErrorMessage(consumeError),
            });
          }
        } else scheduleFutureRun(projectID, taskID, nextRunAt);
      }
      return result;
    }

    const taskKey = buildTaskKey(projectID, taskID);
    if (runningTaskKeys.has(taskKey)) {
      return { ok: false, running: true };
    }

    runningTaskKeys.add(taskKey);
    runningGlobalCount += 1;
    runningCountByProject.set(projectID, (runningCountByProject.get(projectID) || 0) + 1);

    // Every path that holds the running slot must exit through this finally so
    // lock timeouts / fs errors on claim, manual-start, or completion writes
    // cannot permanently stuck-run the task in this process.
    try {
      const runStartedAt = Date.now();

      // Scheduled dispatches must claim the occurrence in shared project config
      // before creating a session. Two server instances (e.g. CLI serve + desktop)
      // each arm their own timer; without this claim both would run (#2710).
      if (reason === 'scheduled') {
        if (!Number.isFinite(scheduledFor)) {
          return { ok: false, skipped: true, reason: 'missing-scheduled-for' };
        }

        const nextAfterClaim = computeNextRunAt(task, Math.max(runStartedAt, scheduledFor + 1));
        const claimPatch = {
          lastScheduledFor: Math.round(scheduledFor),
          lastRunAt: runStartedAt,
          lastStatus: 'running',
          lastError: undefined,
          // Set again once this run creates its session.
          lastSessionId: undefined,
          updatedAt: runStartedAt,
          // Always set nextRunAt so a past once-slot is cleared when there is
          // no following occurrence (omitting the key would leave the past value).
          nextRunAt: Number.isFinite(nextAfterClaim) ? nextAfterClaim : undefined,
        };

        // Duplicate protection is solely lastScheduledFor within slack of this
        // occurrence. Do not reject on advanced disk nextRunAt: lastScheduledFor
        // persists across days, so a second-instance sync inside TASK_DUE_SLACK_MS
        // would otherwise suppress every armed occurrence after the first.
        const canClaimOccurrence = (candidate) => {
          if (!candidate?.enabled) {
            return false;
          }
          const lastScheduledFor = candidate.state?.lastScheduledFor;
          if (
            Number.isFinite(lastScheduledFor)
            && Math.abs(lastScheduledFor - scheduledFor) <= TASK_DUE_SLACK_MS
          ) {
            return false;
          }
          return true;
        };

        let claimResult;
        try {
          if (typeof projectConfigRuntime.updateScheduledTaskStateIf === 'function') {
            claimResult = await projectConfigRuntime.updateScheduledTaskStateIf(
              projectID,
              taskID,
              canClaimOccurrence,
              claimPatch,
            );
          } else {
            // Fallback for older test doubles: unconditional update (single-instance only).
            claimResult = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, claimPatch);
            claimResult = { ...claimResult, updated: Boolean(claimResult?.task) };
          }
        } catch (claimError) {
          const message = safeErrorMessage(claimError);
          logger.warn?.('[ScheduledTasks] occurrence claim failed', {
            projectID,
            taskID,
            error: message,
          });
          rearmFromTaskOrCompute(projectID, taskID, task, Math.max(runStartedAt, scheduledFor + 1));

          // Best-effort record so once tasks are not left enabled-but-inert with
          // no UI signal. Do not clobber a winner that claimed this occurrence.
          const claimFailurePatch = {
            lastStatus: 'error',
            lastError: `Scheduled claim failed: ${message}`,
            updatedAt: Date.now(),
          };
          try {
            if (typeof projectConfigRuntime.updateScheduledTaskStateIf === 'function') {
              const recorded = await projectConfigRuntime.updateScheduledTaskStateIf(
                projectID,
                taskID,
                (candidate) => {
                  const lastScheduledFor = candidate.state?.lastScheduledFor;
                  if (
                    Number.isFinite(lastScheduledFor)
                    && Math.abs(lastScheduledFor - scheduledFor) <= TASK_DUE_SLACK_MS
                  ) {
                    return false;
                  }
                  return true;
                },
                claimFailurePatch,
              );
              if (recorded.task) {
                updateInMemoryTask(projectID, recorded.task);
              }
            } else {
              const recorded = await projectConfigRuntime.updateScheduledTaskState(
                projectID,
                taskID,
                claimFailurePatch,
              );
              if (recorded.task) {
                updateInMemoryTask(projectID, recorded.task);
              }
            }
          } catch {
            updateInMemoryTask(projectID, {
              ...task,
              state: {
                ...(task.state || {}),
                ...claimFailurePatch,
              },
            });
          }

          return { ok: false, skipped: true, reason: 'claim-failed', error: message };
        }

        if (!claimResult?.updated) {
          if (claimResult?.task) {
            updateInMemoryTask(projectID, claimResult.task);
            // Loser must not schedule a past nextRunAt (once-task spin).
            rearmFromTaskOrCompute(
              projectID,
              taskID,
              claimResult.task,
              Math.max(Date.now(), scheduledFor + 1),
            );
          }
          return { ok: false, skipped: true, reason: 'occurrence-claimed' };
        }

        if (claimResult.task) {
          updateInMemoryTask(projectID, claimResult.task);
        }
      } else {
        try {
          const startResult = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, {
            lastRunAt: runStartedAt,
            lastStatus: 'running',
            lastError: undefined,
            lastSessionId: undefined,
            updatedAt: runStartedAt,
          });
          if (startResult.task) {
            updateInMemoryTask(projectID, startResult.task);
          }
        } catch (startError) {
          const message = safeErrorMessage(startError);
          logger.warn?.('[ScheduledTasks] manual start state write failed', {
            projectID,
            taskID,
            error: message,
          });
          return { ok: false, error: message, reason: 'start-state-failed' };
        }
      }

      let status = 'success';
      let sessionID;
      let sessionDirectory;
      let durationMs = 0;
      let errorMessage;
      // Known as soon as the run creates its session, so a run that fails or
      // times out afterwards still points at the session it left behind.
      let createdSessionID;
      const recordCreatedSession = async (id) => {
        createdSessionID = id;
        try {
          const recorded = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, { lastSessionId: id });
          if (recorded.task) {
            updateInMemoryTask(projectID, recorded.task);
          }
        } catch (error) {
          logger.warn?.('[ScheduledTasks] failed to record the run session', {
            projectID,
            taskID,
            error: safeErrorMessage(error),
          });
        }
      };

      try {
        // The watchdog covers the whole turn; when it fires, the run stops
        // waiting for the turn's end.
        const watchdog = new AbortController();
        const runPromise = runTaskWithWatchdog(projectID, task, reason, recordCreatedSession, watchdog.signal);
        let timeoutID;
        const timeoutPromise = new Promise((_, reject) => {
          timeoutID = setTimeout(() => {
            watchdog.abort();
            reject(new Error('scheduled task run timed out'));
          }, maxRunDurationMs);
        });

        const result = await Promise.race([runPromise, timeoutPromise]).finally(() => {
          if (timeoutID) {
            clearTimeout(timeoutID);
          }
        });
        sessionID = result.sessionID;
        sessionDirectory = result.directory;
        durationMs = result.durationMs;
        status = 'success';
        logger.info?.(
          '[ScheduledTasks] run completed',
          { projectID, taskID, status, reason, sessionID, durationMs }
        );
      } catch (error) {
        status = 'error';
        errorMessage = safeErrorMessage(error);
        logger.warn?.('[ScheduledTasks] run failed', {
          projectID,
          taskID,
          reason,
          status,
          error: errorMessage,
        });
      }

      const finishedAt = Date.now();
      if (!durationMs) {
        durationMs = Math.max(0, finishedAt - runStartedAt);
      }
      let latestTask = (tasksByProject.get(projectID)?.get(taskID)) || task;
      const shouldConsumeOneTimeTask = latestTask?.schedule?.kind === 'once' && reason === 'scheduled';
      if (shouldConsumeOneTimeTask && latestTask?.enabled) {
        try {
          const consumed = await projectConfigRuntime.upsertScheduledTask(projectID, {
            ...latestTask,
            enabled: false,
          });
          latestTask = consumed.task || latestTask;
          updateInMemoryTask(projectID, latestTask);
        } catch (consumeError) {
          logger.warn?.('[ScheduledTasks] failed to consume one-time task', {
            projectID,
            taskID,
            error: safeErrorMessage(consumeError),
          });
        }
      }

      const nextRunAt = computeNextRunAt(latestTask, finishedAt);

      const statePatch = {
        lastStatus: status,
        lastDurationMs: durationMs,
        lastError: status === 'error' ? errorMessage : undefined,
        lastSessionId: sessionID ?? createdSessionID,
        nextRunAt: Number.isFinite(nextRunAt) ? nextRunAt : undefined,
        updatedAt: finishedAt,
      };

      let stateResult = { task: null };
      try {
        stateResult = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, statePatch);
        if (stateResult.task) {
          updateInMemoryTask(projectID, stateResult.task);
          if (stateResult.task.enabled) {
            scheduleFutureRun(
              projectID,
              taskID,
              stateResult.task.state?.nextRunAt,
              finishedAt,
            );
          }
        }
      } catch (persistError) {
        const message = safeErrorMessage(persistError);
        logger.warn?.('[ScheduledTasks] run completion state write failed', {
          projectID,
          taskID,
          reason,
          error: message,
        });

        // Keep in-memory status terminal so this process does not advertise
        // a stuck "running" task after the session already finished.
        const recoveredTask = {
          ...latestTask,
          state: {
            ...(latestTask.state || {}),
            lastStatus: status,
            lastDurationMs: durationMs,
            lastError: status === 'error' ? errorMessage : undefined,
            lastSessionId: sessionID ?? createdSessionID,
            nextRunAt: Number.isFinite(nextRunAt) ? nextRunAt : undefined,
            updatedAt: finishedAt,
          },
        };
        updateInMemoryTask(projectID, recoveredTask);

        // Best-effort single retry so persisted lastStatus does not stay 'running'.
        try {
          const retry = await projectConfigRuntime.updateScheduledTaskState(projectID, taskID, statePatch);
          if (retry.task) {
            updateInMemoryTask(projectID, retry.task);
            stateResult = retry;
            if (retry.task.enabled) {
              scheduleFutureRun(projectID, taskID, retry.task.state?.nextRunAt, finishedAt);
            }
          }
        } catch (retryError) {
          logger.warn?.('[ScheduledTasks] run completion state retry failed', {
            projectID,
            taskID,
            reason,
            error: safeErrorMessage(retryError),
          });
          stateResult = { task: recoveredTask };
          rearmFromTaskOrCompute(projectID, taskID, recoveredTask, finishedAt);
        }

        // The session already ran — surface persist failure without treating a
        // successful dispatch as a hard run failure (manual runNow would 500).
        return {
          ok: status === 'success',
          status,
          sessionID,
          directory: sessionDirectory,
          task: stateResult.task || recoveredTask,
          error: status === 'error' ? errorMessage : undefined,
          persistError: message,
          reason: 'completion-state-failed',
        };
      }

      try {
        emitTaskRunEvent?.({
          projectID,
          taskID,
          ranAt: finishedAt,
          status,
          ...(sessionID ? { sessionID } : {}),
        });
      } catch {
      }

      return {
        ok: status === 'success',
        status,
        sessionID,
        directory: sessionDirectory,
        task: stateResult.task || null,
        error: errorMessage,
      };
    } finally {
      releaseRunningSlot(projectID, taskKey);
    }
  };

  const pumpQueue = () => {
    if (!started) {
      return;
    }

    let consumed = false;
    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index];
      if (!canRunTask(item.projectID)) {
        continue;
      }

      queue.splice(index, 1);
      index -= 1;

      const taskKey = buildTaskKey(item.projectID, item.taskID);
      queuedTaskKeys.delete(taskKey);
      consumed = true;

      void runTask(item.projectID, item.taskID, item.reason, item.scheduledFor)
        .catch((error) => {
          logger.warn?.('[ScheduledTasks] queued run rejected', {
            projectID: item.projectID,
            taskID: item.taskID,
            reason: item.reason,
            error: safeErrorMessage(error),
          });
        })
        .finally(() => {
          pumpQueue();
        });
    }

    if (!consumed && queue.length > 0) {
      return;
    }
  };

  const runNow = async (projectID, taskID) => {
    const taskKey = buildTaskKey(projectID, taskID);
    if (runningTaskKeys.has(taskKey)) {
      return {
        ok: false,
        running: true,
        error: 'task is already running',
      };
    }
    if (queuedTaskKeys.has(taskKey)) {
      return {
        ok: false,
        queued: true,
        error: 'task is already queued',
      };
    }

    return runTask(projectID, taskID, 'manual');
  };

  const start = async () => {
    if (started) {
      return;
    }
    started = true;
    await syncAllProjects();
  };

  const stop = () => {
    if (!started) {
      return;
    }
    started = false;
    for (const timer of timersByTaskKey.values()) {
      clearTimeout(timer);
    }
    timersByTaskKey.clear();
    armedRunAtByTaskKey.clear();
    for (const timer of missedRecheckTimers.values()) {
      clearTimeout(timer);
    }
    missedRecheckTimers.clear();
    if (loadRetryTimer) {
      clearTimeout(loadRetryTimer);
      loadRetryTimer = null;
    }
    queuedTaskKeys.clear();
    queue.length = 0;
  };

  // Memory only, so /health can report it without touching the disk.
  const getLoadState = () => ({
    loaded: lastLoadAt !== null && loadFailures.size === 0,
    lastLoadAt,
    loadErrors: Array.from(loadFailures.values()),
  });

  const getStatus = () => {
    let enabledCount = 0;
    for (const taskMap of tasksByProject.values()) {
      for (const task of taskMap.values()) {
        if (task?.enabled) {
          enabledCount += 1;
        }
      }
    }

    const runningCount = runningTaskKeys.size;
    return {
      hasEnabledScheduledTasks: enabledCount > 0,
      hasRunningScheduledTasks: runningCount > 0,
      enabledScheduledTasksCount: enabledCount,
      runningScheduledTasksCount: runningCount,
      loadErrors: getLoadState().loadErrors,
    };
  };

  return {
    start,
    stop,
    syncAllProjects,
    syncProject,
    runNow,
    getStatus,
    getLoadState,
    validateTarget: (projectID, sessionID) => existingSessionTasks.validateTarget(projectID, sessionID),
    listEligibleTargets: (projectID, candidates) => existingSessionTasks.listEligibleTargets(projectID, candidates),
    beforeScheduledTaskSend: (sessionID, directory, item) => existingSessionTasks.beforeSend(sessionID, directory, item),
    onScheduledTaskResult: (provenance, status, error) => existingSessionTasks.result(provenance, status, error),
    cancelWaitingPrompt: (projectID, taskID) => existingSessionTasks?.cancel(projectID, taskID),
  };
};

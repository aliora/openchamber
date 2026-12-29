import crypto from 'node:crypto';

import { maskSecrets } from './secret-mask.js';

const MAX_TITLE_LENGTH = 72;
const MAX_STEPS = 60;
const MAX_CARDS = 40;
// The next turn of a session with words waiting in it starts at once.
const IDLE_MS = 10 * 1000;
const OPEN = new Set(['queued', 'running', 'waiting']);

export const cardTitle = (text) => {
  const line = maskSecrets(String(text ?? '')).replace(/\s+/g, ' ').trim();
  if (line.length <= MAX_TITLE_LENGTH) return line.replace(/[.!]$/, '');
  return `${line.slice(0, MAX_TITLE_LENGTH).replace(/\s+\S*$/, '')}…`;
};

const closeSteps = (steps, status) =>
  steps.map((step) => ({ ...step, status: OPEN.has(step.status) ? status : step.status, ...(step.steps && { steps: closeSteps(step.steps, status) }) }));

/**
 * The work Vega gave away, as cards: what was asked, the steps in plain words and the sub-sessions under it.
 * `publish(card)` gets the whole card at every change, `save(card)` when it opens and closes; the last one saved
 * under an id counts, and one that never closed was cut off by a restart.
 */
export function createWorkCards({ publish, save, saved = [], now = Date.now }) {
  const cards = new Map(saved.map((card) => [card.id, OPEN.has(card.status) ? { ...card, status: 'stopped', steps: closeSteps(card.steps, 'stopped') } : card]));
  const children = new Map();
  let running = new Map();
  let queue = [];
  let active = null;
  let latest = null;
  /** How the last turn of the session ended, and when. */
  let lastTurn = null;

  const show = (card, { keep = false } = {}) => {
    const shown = structuredClone(card);
    publish(shown);
    if (keep) save(shown);
  };

  const add = (fields) => {
    const card = { id: `work-${crypto.randomUUID().slice(0, 8)}`, steps: [], ...fields };
    cards.set(card.id, card);
    if (cards.size > MAX_CARDS) cards.delete(cards.keys().next().value);
    show(card, { keep: true });
    return card;
  };

  const childrenOf = (card) => [...children.values()].filter((child) => child.card === card);

  const settle = (card) => {
    const open = childrenOf(card);
    if (card !== active && open.length === 0) {
      card.status = card.outcome ?? 'done';
      delete card.outcome;
      card.steps = closeSteps(card.steps, card.status);
      card.endedAt = now();
      show(card, { keep: true });
      return;
    }
    const asks = card === active && [...running.values()].some((step) => step.status === 'waiting');
    card.status = asks || open.some((child) => child.waiting) ? 'waiting' : 'running';
    show(card);
  };

  const givenBeforeLastTurnEnded = (card) => Boolean(lastTurn) && card.startedAt <= lastTurn.at;

  /** A session answers words that came during a turn within that turn or the next. Idle, it has none left, so these cards end like its last turn. */
  const closeAnswered = () => {
    if (active || !lastTurn || now() - lastTurn.at < IDLE_MS) return;
    const answered = queue.filter(givenBeforeLastTurnEnded);
    queue = queue.filter((card) => !answered.includes(card));
    for (const card of answered) {
      Object.assign(card, { status: lastTurn.status, endedAt: lastTurn.at });
      show(card, { keep: true });
    }
  };

  const startStep = (owner, tools, toolKey, text, status = 'running') => {
    if (!text) return false;
    let step = owner.steps.at(-1);
    if (step?.text !== text || step.steps) {
      step = { id: crypto.randomUUID().slice(0, 8), text };
      owner.steps.push(step);
      if (owner.steps.length > MAX_STEPS) {
        owner.steps.shift();
        owner.dropped = (owner.dropped ?? 0) + 1;
      }
    }
    step.status = status;
    tools.set(toolKey, step);
    return true;
  };

  const finishStep = (tools, toolKey) => {
    const step = tools.get(toolKey);
    if (!step) return false;
    tools.delete(toolKey);
    if (![...tools.values()].includes(step)) step.status = 'done';
    return true;
  };

  const finishAll = (tools) => {
    if (tools.size === 0) return false;
    for (const toolKey of [...tools.keys()]) finishStep(tools, toolKey);
    return true;
  };

  const startChild = (job) => {
    const title = cardTitle(job.title);
    const { hostId, sessionId } = job;
    if (!active) {
      const card = add({ id: `work-${job.id}`, title, status: 'running', startedAt: job.startedAt, hostId, sessionId });
      children.set(job.id, { card, step: card, tools: new Map(), waiting: false });
      return;
    }
    const step = { id: job.id, text: title, status: 'running', steps: [], hostId, sessionId };
    active.steps.push(step);
    children.set(job.id, { card: active, step, tools: new Map(), waiting: false });
    show(active);
  };

  const endChild = (jobId, status) => {
    const child = children.get(jobId);
    if (!child) return;
    children.delete(jobId);
    if (child.step === child.card) child.card.outcome = status;
    else child.step.status = status;
    child.step.steps = closeSteps(child.step.steps, status === 'error' ? 'done' : status);
    settle(child.card);
  };

  const showOwner = (jobId, changed) => {
    if (changed) show(children.get(jobId).card);
  };

  return {
    /** Work was handed over; it waits when the work before it is still going on. */
    open(task) {
      closeAnswered();
      const card = add({ title: cardTitle(task), status: active || queue.length > 0 ? 'queued' : 'running', startedAt: now() });
      queue.push(card);
      return card.id;
    },

    withdraw(id) {
      const card = cards.get(id);
      if (!card) return;
      cards.delete(id);
      queue = queue.filter((waiting) => waiting !== card);
      if (active === card) active = null;
      for (const [jobId, child] of children) if (child.card === card) children.delete(jobId);
      publish({ id, status: 'withdrawn' });
      save({ id, status: 'withdrawn' });
    },

    /** Without new work, a turn is the result of a sub-session coming back to the work that started it. */
    workStarted() {
      if (active) return;
      closeAnswered();
      active = queue.shift() ?? (latest?.steps.some((step) => step.steps) && cards.has(latest.id) ? latest : null);
      if (!active) return;
      latest = active;
      delete active.endedAt;
      settle(active);
    },

    toolStarted(toolKey, text, { waits = false } = {}) {
      if (active && startStep(active, running, toolKey, text, waits ? 'waiting' : 'running')) settle(active);
    },
    toolFinished(toolKey) {
      if (active && finishStep(running, toolKey)) settle(active);
    },
    toolsFinished() {
      if (active && finishAll(running)) settle(active);
    },

    /** The work that goes on and when it was given, null without any. */
    openWork() {
      const card = active ?? queue[0];
      return card ? { id: card.id, startedAt: card.startedAt } : null;
    },

    /** `id` closes work that failed before it began. */
    workEnded(status, id) {
      const card = id ? cards.get(id) : active;
      if (!card || (id && !OPEN.has(card.status))) return;
      queue = queue.filter((waiting) => waiting !== card);
      if (card === active) {
        if (status === 'done') finishAll(running);
        running = new Map();
        active = null;
        lastTurn = { status, at: now() };
      }
      card.outcome = status;
      settle(card);
    },

    /**
     * The call ended while the work goes on: its session is followed under `key` from here on, with the work that
     * still waits in it. Without a key no session took the work, so it was never done.
     */
    detach(key) {
      const [card, ...next] = [active, ...queue].filter(Boolean);
      active = null;
      queue = [];
      if (!card) return;
      if (key) children.set(key, { card, step: card, tools: running, waiting: false, next });
      running = new Map();
      if (key) return;
      for (const dropped of [card, ...next]) {
        dropped.outcome = 'stopped';
        settle(dropped);
      }
    },
    detachedEnded(key, status) {
      const { next = [] } = children.get(key) ?? {};
      endChild(key, status);
      const [card, ...rest] = next;
      if (!card) return;
      children.set(key, { card, step: card, tools: new Map(), waiting: false, next: rest });
      settle(card);
    },

    /** Follows the job store: a running job has a place on a card, and its end closes that place. */
    syncJobs(jobs) {
      for (const job of jobs) {
        const child = children.get(job.id);
        const open = job.status === 'running' || job.status === 'waiting';
        if (open && !child) startChild(job);
        if (!open) endChild(job.id, job.status);
        const place = children.get(job.id);
        const waiting = job.status === 'waiting';
        if (!place || place.waiting === waiting) continue;
        place.waiting = waiting;
        place.step.status = waiting ? 'waiting' : 'running';
        settle(place.card);
      }
    },
    jobStopped(jobId) {
      endChild(jobId, 'stopped');
    },
    jobToolStarted(jobId, toolKey, text) {
      const child = children.get(jobId);
      showOwner(jobId, child && startStep(child.step, child.tools, toolKey, text));
    },
    jobToolFinished(jobId, toolKey) {
      const child = children.get(jobId);
      showOwner(jobId, child && finishStep(child.tools, toolKey));
    },
    jobToolsFinished(jobId) {
      const child = children.get(jobId);
      showOwner(jobId, child && finishAll(child.tools));
    },

    /** The ids of the work a restart of this server would cut off. */
    underWay() {
      const followed = [...children.values()].flatMap(({ card, next = [] }) => [card, ...next]);
      const waiting = active ? queue : queue.filter((card) => !givenBeforeLastTurnEnded(card));
      return [...new Set([...(active ? [active] : []), ...waiting, ...followed])].map(({ id }) => id);
    },

    list() {
      return structuredClone([...cards.values()]);
    },

    /** Whether the session these cards belong to works, or has work waiting in it. */
    get isSessionBusy() {
      return Boolean(active) || queue.length > 0;
    },

    /** Whether any work of these cards still goes on. */
    get isOpen() {
      return [...cards.values()].some(({ status }) => OPEN.has(status));
    },

    clear() {
      cards.clear();
      children.clear();
      running = new Map();
      queue = [];
      active = null;
      latest = null;
      lastTurn = null;
    },
  };
}

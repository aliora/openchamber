import crypto from 'node:crypto';

import { describeFailure, failedTurn } from './errors.js';
import { LOCAL_HOST_ID } from './hosts.js';
import { createPhoneNoticeStore } from './phone-notice-store.js';
import { formatWatchNews, isBusyBelow, shortTitle, WAITING_STATES } from './session-watch.js';

const SETTLE_MS = 4000;
const ASK_SETTLE_MS = 3000;
const JOB_SUMMARY_WAIT_MS = 8000;
const RETRY_MS = 30 * 1000;
// At the computer a shorter turn is the owner chatting in that session's own window.
const MIN_TURN_AT_COMPUTER_MS = 20 * 1000;
const OFFLINE_MS = 5 * 60 * 1000;
const OFFLINE_REPEAT_MS = 60 * 60 * 1000;
const ACCOUNT_REPEAT_MS = 12 * 60 * 60 * 1000;
const BURST_WINDOW_MS = 60 * 1000;
const BURST_SIZE = 3;
const BURST_HOLD_MS = 15 * 1000;
const MAX_BODY_CHARS = 180;

const ASK_EVENTS = new Set(['form.created', 'permission.asked', 'form.replied', 'form.cancelled', 'permission.replied']);
const SETTING_OF_ENDING = { finished: 'finished', failed: 'failed', interrupted: 'failed' };

/** What the push service and a locked phone without its key can see: never a name, a host or a session. */
const PUBLIC_LINES = {
  permission: 'Bir oturum izin bekliyor.',
  question: 'Bir oturum cevap bekliyor.',
  finished: 'Bir iş bitti.',
  failed: 'Bir iş yarım kaldı.',
  undelivered: 'Bir iş iletilemedi.',
  account: 'Bir hesap ilgini bekliyor.',
  started: 'Zamanlanmış bir iş başladı.',
  offline: 'Bir makineye ulaşılamıyor.',
  several: 'Birkaç iş bitti.',
  agent: 'Bir ajanın sana mesajı var.',
  review: 'Bir video kararını bekliyor.',
  publish: 'Bir video yayın kararını bekliyor.',
  stuck: 'Bir video takıldı.',
};

const opaque = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

const clip = (text) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length <= MAX_BODY_CHARS ? line : `${line.slice(0, MAX_BODY_CHARS - 1).replace(/\s+\S*$/, '')}…`;
};

const firstSentence = (text) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clip(line.match(/^.{12,}?[.!?…](?=\s|$)/)?.[0] ?? line);
};

const keyOf = (hostId, sessionId) => `${hostId}:${sessionId}`;
const partsOf = (key) => {
  const cut = key.indexOf(':');
  return { hostId: key.slice(0, cut), sessionId: key.slice(cut + 1) };
};

/** What an agent of this server tells the owner with its notify tool, in its own words. */
export const agentPhoneNotice = ({ title, body = '', sessionId }) => ({
  title: 'Vega',
  body: PUBLIC_LINES.agent,
  level: 'active',
  threadId: sessionId && opaque(keyOf(LOCAL_HOST_ID, sessionId)),
  sealed: { title, body, data: { kind: 'agent', ...(sessionId && { hostId: LOCAL_HOST_ID, sessionId }) } },
});

/** A video that waits for the owner's decision. The phone shows the open seal on its lock screen, so the title stays out of the words. */
export const reviewPhoneNotice = ({ story, sha, turn, question, session }) => ({
  title: 'Vega',
  body: PUBLIC_LINES[question ?? 'review'],
  level: 'active',
  tag: opaque(`review:${story}:${sha}:${turn}`),
  threadId: opaque('review'),
  sealed: { title: question ? 'Video yayını' : 'Video onayı', body: PUBLIC_LINES[question ?? 'review'], data: { kind: 'review', story, sha, ...(session && { hostId: session.hostId, sessionId: session.sessionId }) } },
});

/** Work on the videos that goes on only with the owner's help: one notice for everything found at once. */
export const stuckPhoneNotice = (entries) => ({
  title: 'Vega',
  body: PUBLIC_LINES.stuck,
  level: 'active',
  tag: opaque(`stuck:${entries.map(({ story, text }) => `${story}:${text}`).join('|')}`),
  threadId: opaque('review'),
  sealed: {
    title: entries.length > 1 ? `${entries.length} iş takıldı` : 'Video takıldı',
    body: clip(entries.map(({ title, text }) => (title ? `${title}: ${text}` : text)).join(' · ')),
    data: { kind: 'stuck' },
  },
});

const endingOf = ({ type, data }) => {
  if (type === 'session.execution.succeeded') return 'finished';
  if (type === 'session.execution.failed') return 'failed';
  // OpenCode names no reason for the owner's own stop.
  return (data.reason || 'user') === 'user' ? 'stopped' : 'interrupted';
};

/**
 * Decides what the owner's phone is told and sends it, one notice per event. Events only mark a session; what is
 * sent comes from the host's session list read after a short wait. A turn's record is removed from disk before its
 * notice goes out, so a restart can lose a notice but never repeat one.
 *
 * `readSession` reads a session as the phone's panel does, the brain's own included. `jobOf` finds the job Vega
 * follows in a session, `isBrain` its own conversations, `isHidden` everything the session list leaves out.
 */
export function createPhoneNotices({ hosts, file, push, readSession, jobOf, isBrain, isHidden, isTalking, isAtComputer, onChange = () => {}, now = Date.now, timers = globalThis, logger = console }) {
  const store = createPhoneNoticeStore({ file, now, logger });
  const marks = new Map();
  const summaries = new Map();
  const openPages = new Map();
  const screens = new Map();
  const pendingTimers = new Map();
  const finishedAt = [];
  const heldFinishes = [];

  /** Runs `work` once after `ms`; asked again under the same name before that, it changes nothing. */
  const later = (name, ms, work) => {
    if (pendingTimers.has(name)) return;
    const run = async () => {
      pendingTimers.delete(name);
      try {
        await work();
      } catch (error) {
        logger.warn('[vega] phone notice:', error.message);
      }
    };
    pendingTimers.set(name, timers.setTimeout(() => void run(), ms));
  };
  const cancel = (name) => {
    timers.clearTimeout(pendingTimers.get(name));
    pendingTimers.delete(name);
  };

  const isOn = (setting) => store.settings()[setting] && (store.settings().atComputer || !isAtComputer());
  /** The brain's session is what the phone shows whenever it shows no other. */
  const isOnScreen = (hostId, sessionId) =>
    [...screens.values()].some((screen) => screen.active && (screen.sessionId ? screen.hostId === hostId && screen.sessionId === sessionId : isBrain(hostId, sessionId)));
  const isChatOnScreen = () => [...screens.values()].some((screen) => screen.active && !screen.sessionId);
  const isSilent = (hostId, sessionId) => store.isMuted(keyOf(hostId, sessionId)) || isOnScreen(hostId, sessionId);
  const placed = (title, hostId) => `${title} · ${hosts.labelOf(hostId)}`;
  const titleOf = (hostId, sessionId, title) => placed(isBrain(hostId, sessionId) ? 'Vega' : shortTitle(title), hostId);

  const send = async ({ kind, id, title, body, level = 'active', thread = id, data = {} }) => {
    try {
      await push({
        title: 'Vega',
        body: PUBLIC_LINES[kind],
        level,
        tag: opaque(id),
        threadId: opaque(thread),
        sealed: { title, body: clip(body), data: { kind, ...data } },
      });
    } catch (error) {
      logger.warn('[vega] phone notice could not be sent:', error.message);
    }
  };
  const sendOnce = async (key, notice) => {
    if (store.wasSent(key, notice.repeatMs)) return;
    store.markSent(key);
    await send({ id: key, ...notice });
  };

  const accountNotice = (hostId, { kind, resetsAt, line }) =>
    sendOnce(kind === 'quota' ? `quota:${resetsAt ?? hostId}` : `auth:${hostId}`, {
      kind: 'account',
      title: placed(kind === 'quota' ? 'Hesap sınırı doldu' : 'Hesap girişi düştü', hostId),
      body: line,
      repeatMs: ACCOUNT_REPEAT_MS,
      data: { hostId },
    });
  const isAccountProblem = ({ kind }) => kind === 'quota' || kind === 'auth';

  const flushFinishes = async () => {
    const held = heldFinishes.splice(0);
    if (held.length === 1) return send(held[0].notice);
    const names = held.map(({ kind, name }) => ({ kind, name }));
    return send({ kind: 'several', id: `several:${now()}`, title: `${held.length} iş bitti`, body: formatWatchNews(names) });
  };

  const sendFinish = async (name, notice) => {
    while (finishedAt.length && now() - finishedAt[0] >= BURST_WINDOW_MS) finishedAt.shift();
    if (finishedAt.length < BURST_SIZE && heldFinishes.length === 0) {
      finishedAt.push(now());
      return send(notice);
    }
    heldFinishes.push({ kind: notice.kind, name, notice });
    later('finishes', BURST_HOLD_MS, flushFinishes);
  };

  const originOf = async (hostId, sessionId) => {
    const record = await hosts.getJson(hostId, `/api/session/${encodeURIComponent(sessionId)}`).catch(() => null);
    return record?.data?.metadata?.openchamber ?? {};
  };

  const isMainSession = (hostId, row) => !row.parentID || Boolean(jobOf(hostId, row.id)) || isBrain(hostId, row.parentID);

  const drop = (key) => {
    marks.delete(key);
    summaries.delete(key);
    store.ended(key);
  };

  const failureOf = async (hostId, sessionId, mark) => {
    if (mark.ending !== 'failed') return null;
    const message = mark.error || (await failedTurn(hosts, hostId, sessionId));
    return describeFailure(message, { hostLabel: hosts.labelOf(hostId) });
  };

  const resultLine = async (hostId, sessionId, summary) => {
    if (summary) return firstSentence(summary);
    const { lines } = await readSession({ hostId, sessionId });
    return firstSentence(lines.at(-1)) || 'Bitti.';
  };

  /** Settles one ended turn: 'hold' keeps its mark, anything else forgets it. */
  const settle = async (hostId, key, mark, rows, childrenOf) => {
    const { sessionId } = partsOf(key);
    const row = rows.find(({ id }) => id === sessionId);
    const startedAt = store.startedAt(key) ?? mark.at;
    const summary = summaries.get(key);
    const brains = isBrain(hostId, sessionId);
    const isCounted = row && !WAITING_STATES.has(row.state) && row.state !== 'running' && (brains || (!isHidden(hostId, sessionId) && isMainSession(hostId, row)));
    if (isCounted && !brains && isBusyBelow(row, childrenOf)) return;
    const awaitsSummary = mark.ending === 'finished' && !summary && jobOf(hostId, sessionId) && now() - mark.at < JOB_SUMMARY_WAIT_MS;
    if (isCounted && awaitsSummary) {
      later(`settle:${hostId}`, JOB_SUMMARY_WAIT_MS - (now() - mark.at), () => settleHost(hostId));
      return;
    }
    drop(key);
    if (!isCounted) return;

    const failure = await failureOf(hostId, sessionId, mark);
    if (failure && isAccountProblem(failure)) {
      if (isOn('accounts')) await accountNotice(hostId, failure);
      return;
    }
    if (brains || isTalking() || isSilent(hostId, sessionId)) return;
    if (mark.ending === 'finished' && isAtComputer() && mark.at - startedAt < MIN_TURN_AT_COMPUTER_MS) return;
    const origin = await originOf(hostId, sessionId);
    if (origin.notify === false || !isOn(origin.kind === 'scheduled' ? 'scheduled' : SETTING_OF_ENDING[mark.ending])) return;

    const isFinished = mark.ending === 'finished';
    const notice = {
      kind: isFinished ? 'finished' : 'failed',
      id: `end:${key}`,
      title: titleOf(hostId, sessionId, row.title),
      body: isFinished ? await resultLine(hostId, sessionId, summary) : (failure?.line ?? 'İş yarıda kaldı.'),
      thread: key,
      data: { hostId, sessionId },
    };
    if (isFinished) await sendFinish(shortTitle(row.title), notice);
    else await send(notice);
  };

  const settleHost = async (hostId) => {
    const taken = [...marks].filter(([key]) => partsOf(key).hostId === hostId);
    if (taken.length === 0) return;
    let rows;
    try {
      rows = (await hosts.getJson(hostId, '/api/sessions/summary'))?.sessions ?? [];
    } catch (error) {
      later(`settle:${hostId}`, RETRY_MS, () => settleHost(hostId));
      throw error;
    }
    const childrenOf = Map.groupBy(rows, (row) => row.parentID);
    for (const [key, mark] of taken) {
      // A turn started while the list was read; its own end will be told.
      if (marks.get(key) === mark) await settle(hostId, key, mark, rows, childrenOf);
    }
  };
  const settleSoon = (hostId) => later(`settle:${hostId}`, SETTLE_MS, () => settleHost(hostId));

  const askNotice = (hostId, sessionId, { title, pending }) => {
    const isPermission = pending.kind === 'permission';
    const questions = pending.questions ?? [];
    return {
      kind: isPermission ? 'permission' : 'question',
      level: 'time-sensitive',
      title: titleOf(hostId, sessionId, title),
      body: isPermission ? [pending.title, pending.detail].filter(Boolean).join(': ') : questions[0]?.text || pending.title,
      thread: keyOf(hostId, sessionId),
      data: { hostId, sessionId, itemId: pending.id, canReply: questions.length === 1 && questions[0].custom === true },
    };
  };
  const askKey = (hostId, sessionId, itemId) => `ask:${keyOf(hostId, sessionId)}:${itemId}`;

  const tellAsk = async (hostId, sessionId) => {
    const session = await readSession({ hostId, sessionId });
    if (session.failed && session.failed !== 'missing') {
      later(`ask:${keyOf(hostId, sessionId)}`, RETRY_MS, () => tellAsk(hostId, sessionId));
      return;
    }
    if (!session.pending || isSilent(hostId, sessionId) || !isOn('asks')) return;
    await sendOnce(askKey(hostId, sessionId, session.pending.id), askNotice(hostId, sessionId, session));
  };
  const tellAskSoon = (hostId, sessionId) => later(`ask:${keyOf(hostId, sessionId)}`, ASK_SETTLE_MS, () => tellAsk(hostId, sessionId));

  const tellPage = async (hostId, sessionId, toolId) => {
    const title = openPages.get(toolId);
    openPages.delete(toolId);
    if (title === undefined || isSilent(hostId, sessionId) || !isOn('asks')) return;
    const session = await readSession({ hostId, sessionId });
    await sendOnce(askKey(hostId, sessionId, toolId), {
      kind: 'question',
      level: 'time-sensitive',
      title: titleOf(hostId, sessionId, session.title),
      body: title || 'Cevabını bekleyen bir sayfa var.',
      thread: keyOf(hostId, sessionId),
      data: { hostId, sessionId },
    });
  };

  const tellScheduledStart = async (hostId, sessionId, startedAt) => {
    if ((await originOf(hostId, sessionId)).kind !== 'scheduled') return;
    const { title } = await readSession({ hostId, sessionId });
    await sendOnce(`start:${keyOf(hostId, sessionId)}:${startedAt}`, {
      kind: 'started',
      level: 'passive',
      title: titleOf(hostId, sessionId, title),
      body: 'Zamanlanmış iş başladı.',
      thread: keyOf(hostId, sessionId),
      data: { hostId, sessionId },
    });
  };

  const runningOn = (hostId) => store.running().filter((key) => partsOf(key).hostId === hostId);

  const tellOffline = async (hostId) => {
    if (!hosts.has(hostId) || !isOn('hostOffline')) return;
    const count = runningOn(hostId).filter((key) => !isHidden(hostId, partsOf(key).sessionId)).length;
    if (count === 0) return;
    await sendOnce(`offline:${hostId}`, {
      kind: 'offline',
      level: 'passive',
      title: `${hosts.labelOf(hostId)} bağlantısı koptu`,
      body: `${count} iş yarım; bağlantı gelince haber veririm.`,
      repeatMs: OFFLINE_REPEAT_MS,
      data: { hostId },
    });
  };

  const newestOutcome = async (hostId, sessionId) => {
    const page = await hosts.getJson(hostId, `/api/session/${encodeURIComponent(sessionId)}/message?limit=3`);
    return (page?.data ?? []).find((record) => record.type === 'idle')?.outcome;
  };

  /** A turn that ended while this host's events were not heard. */
  const catchUpTurn = async (hostId, key, row) => {
    if (marks.has(key) || row?.state === 'running' || WAITING_STATES.has(row?.state)) return;
    const outcome = row && (await newestOutcome(hostId, row.id));
    if (outcome === 'failed') marks.set(key, { ending: 'failed', at: now() });
    else if (outcome === 'succeeded') marks.set(key, { ending: 'finished', at: now() });
    else drop(key);
  };

  /** What already waited when a host is first seen was asked before the phone could be told; it is not news. */
  const learnAsk = async (hostId, sessionId) => {
    const { pending } = await readSession({ hostId, sessionId });
    if (pending) store.markSent(askKey(hostId, sessionId, pending.id));
  };

  const catchUp = async (hostId) => {
    if (!hosts.has(hostId)) return;
    try {
      const rows = (await hosts.getJson(hostId, '/api/sessions/summary'))?.sessions ?? [];
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const row of rows) {
        const key = keyOf(hostId, row.id);
        if (row.state === 'running' && store.startedAt(key) === undefined) store.started(key, now());
      }
      for (const key of runningOn(hostId)) await catchUpTurn(hostId, key, byId.get(partsOf(key).sessionId));
      const isFirst = !store.isKnownHost(hostId);
      for (const row of rows.filter(({ state }) => WAITING_STATES.has(state))) await (isFirst ? learnAsk : tellAsk)(hostId, row.id);
      store.knowHost(hostId);
      settleSoon(hostId);
    } catch (error) {
      later(`catch-up:${hostId}`, RETRY_MS, () => catchUp(hostId));
      throw error;
    }
  };

  const disconnected = (hostId) => later(`offline:${hostId}`, OFFLINE_MS, () => tellOffline(hostId));
  for (const key of store.running()) disconnected(partsOf(key).hostId);

  const onExecution = (hostId, event) => {
    const { type, data } = event;
    const key = keyOf(hostId, data.sessionID);
    if (type === 'session.execution.started') {
      marks.delete(key);
      summaries.delete(key);
      store.started(key, now());
      if (isOn('scheduledStarted')) later(`start:${key}`, SETTLE_MS, () => tellScheduledStart(hostId, data.sessionID, store.startedAt(key)));
      return;
    }
    // A machine shutting down keeps its turn; the resumed one reports the real end.
    if (data.reason === 'shutdown' || store.startedAt(key) === undefined) return;
    const ending = endingOf(event);
    if (ending === 'stopped') drop(key);
    else marks.set(key, { ending, at: now(), error: data.error?.message || data.error?.type });
  };

  return {
    onEvent(hostId, event) {
      const { type, data = {} } = event;
      const sessionId = data.sessionID ?? data.form?.sessionID;
      if (!sessionId) return;
      if (ASK_EVENTS.has(type)) tellAskSoon(hostId, sessionId);
      if (!type.startsWith('session.execution.')) return;
      onExecution(hostId, event);
      settleSoon(hostId);
    },
    /** Vega's own sentence about a finished job; it takes the place of the session's last line. */
    jobSummary(hostId, sessionId, text) {
      const key = keyOf(hostId, sessionId);
      if (!marks.has(key)) return;
      summaries.set(key, text);
      cancel(`settle:${hostId}`);
      later(`settle:${hostId}`, 0, () => settleHost(hostId));
    },
    pageWaiting(hostId, sessionId, toolId, title) {
      openPages.set(toolId, title);
      later(`page:${toolId}`, ASK_SETTLE_MS, () => tellPage(hostId, sessionId, toolId));
    },
    pageEnded(toolId) {
      openPages.delete(toolId);
    },
    /** A job that never reached its machine; the phone opens Vega's chat with `prompt` ready to send again. */
    async undelivered({ title, hostId, prompt, reason }) {
      if (isTalking() || isChatOnScreen() || !isOn('undelivered')) return;
      const where = hosts.has(hostId) ? ` · ${hosts.labelOf(hostId)}` : '';
      await send({ kind: 'undelivered', id: `undelivered:${crypto.randomUUID()}`, title: `İletilemedi: ${shortTitle(title)}${where}`, body: reason, data: { draft: prompt } });
    },
    connected(hostId) {
      cancel(`offline:${hostId}`);
      cancel(`catch-up:${hostId}`);
      later(`catch-up:${hostId}`, 0, () => catchUp(hostId));
    },
    disconnected,
    screen(client, { active, hostId, sessionId }) {
      screens.set(client, { active: active === true, hostId, sessionId });
    },
    clientLeft(client) {
      screens.delete(client);
    },
    state: () => ({ type: 'notices', settings: store.settings(), muted: store.muted().map(partsOf) }),
    configure(patch) {
      store.configure(patch);
      onChange();
    },
    isMuted: (hostId, sessionId) => store.isMuted(keyOf(hostId, sessionId)),
    mute({ hostId, sessionId, muted }) {
      if (store.isMuted(keyOf(hostId, sessionId)) === (muted === true)) return;
      store.mute(keyOf(hostId, sessionId), muted === true);
      onChange();
    },
    stop() {
      for (const name of [...pendingTimers.keys()]) cancel(name);
    },
  };
}

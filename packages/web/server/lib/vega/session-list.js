import { cardTitle } from './work-cards.js';

const GROUP_MS = 2000;
const RECENT_MS = 3 * 60 * 60 * 1000;
const MAX_SESSIONS = 30;
const STATUSES = { running: 'running', 'waiting-input': 'waiting', 'waiting-permission': 'waiting', failed: 'error' };
const ORDER = ['running', 'waiting', 'error', 'done'];
const statusOf = (row) => STATUSES[row.state] ?? 'done';
const titleOf = (row) => cardTitle(row.title) || 'Adsız oturum';
const CHANGES = /^(?:session\.(?:created|updated|renamed|archived|unarchived|deleted|execution\.\w+)|(?:permission|form)\.\w+)$/;

/** Whether an event can change a list of sessions: which there are, their names or what they do. */
export const changesSessionList = (type) => CHANGES.test(type);

/** A session's name and status as every screen of the app shows them. */
export const describeRow = (row) => ({ title: titleOf(row), status: statusOf(row), updatedAt: row.updatedAt });

/**
 * The sessions of every machine for a client that lists them: those at work, those that wait or failed, what ended
 * in the last hours, and the parents of all these. Events only ask for a new reading; state comes from the hosts.
 */
export function createSessionList({ hosts, publish, isHidden, isWatched, now = Date.now, timers = globalThis, logger = console }) {
  const steps = new Map();
  const rowsByHost = new Map();
  const readings = new Map();
  const changed = new Set();
  let listed = [];
  let sent = '';
  let timer = null;

  const shown = (hostId, rows) => {
    const visible = rows.filter((row) => !isHidden(hostId, row.id));
    const byId = new Map(visible.map((row) => [row.id, row]));
    const rank = (row) => ORDER.indexOf(statusOf(row));
    const picked = visible
      .filter((row) => statusOf(row) !== 'done' || now() - row.updatedAt < RECENT_MS)
      .sort((left, right) => rank(left) - rank(right) || right.updatedAt - left.updatedAt)
      .slice(0, MAX_SESSIONS);
    const kept = new Set(picked);
    for (const row of kept) if (byId.has(row.parentID)) kept.add(byId.get(row.parentID));
    return [...kept].map((row) => {
      const status = statusOf(row);
      return {
        id: row.id,
        title: titleOf(row),
        status,
        parentID: byId.has(row.parentID) ? row.parentID : undefined,
        step: status === 'done' ? undefined : steps.get(`${hostId}:${row.id}`),
        updatedAt: row.updatedAt,
      };
    });
  };

  const publishIfChanged = () => {
    listed = hosts.list().filter(({ id }) => rowsByHost.has(id)).map(({ id, label }) => {
      const rows = rowsByHost.get(id);
      return { id, label, online: Boolean(rows), sessions: shown(id, rows ?? []) };
    });
    const next = JSON.stringify(listed);
    if (next === sent) return;
    sent = next;
    publish(listed);
  };

  const readHost = async ({ id, online }) => {
    const reading = (readings.get(id) ?? 0) + 1;
    readings.set(id, reading);
    // An unreachable machine can take many seconds to fail; it must not look reachable until then.
    if (!online) rowsByHost.set(id, null);
    let rows = null;
    try {
      rows = (await hosts.getJson(id, '/api/sessions/summary'))?.sessions ?? [];
    } catch (error) {
      logger.warn('[vega] sessions were not read:', error.message);
    }
    if (readings.get(id) !== reading) return;
    rowsByHost.set(id, rows);
    publishIfChanged();
  };

  const refresh = (hostIds) => Promise.all(hosts.list().filter(({ id }) => !hostIds || hostIds.has(id)).map(readHost));

  const schedule = (hostId) => {
    if (!isWatched()) return;
    changed.add(hostId);
    timer ??= timers.setTimeout(() => {
      timer = null;
      const hostIds = new Set(changed);
      changed.clear();
      void refresh(hostIds);
    }, GROUP_MS);
  };

  return {
    refresh: () => refresh(),
    refreshHost: (hostId) => refresh(new Set([hostId])),
    hostChanged: schedule,
    current: () => listed,
    onEvent(hostId, { type }) {
      if (changesSessionList(type)) schedule(hostId);
    },
    toolCalled(hostId, sessionId, text) {
      if (!text) return;
      steps.set(`${hostId}:${sessionId}`, text);
      schedule(hostId);
    },
    dispose() {
      timers.clearTimeout(timer);
    },
  };
}

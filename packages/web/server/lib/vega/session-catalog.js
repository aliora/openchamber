import crypto from 'node:crypto';

import { changesSessionList, describeRow } from './session-list.js';
import { activeRecords, readSessionRecords } from './session-records.js';

const GROUP_MS = 3000;
const REREAD_MS = 60 * 1000;
const SLOW_MS = 5000;
const PAGE_ROWS = 200;

const folderName = (directory) => String(directory ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? '';

const revisionOf = (rows) => {
  const hash = crypto.createHash('sha256');
  for (const id of [...rows.keys()].sort()) hash.update(rows.get(id).text);
  return hash.digest('hex').slice(0, 16);
};

/**
 * Every active session of every machine, for a client while it shows the whole list. Each machine is read and sent
 * by itself, so a slow one holds back nobody. A client says which revision of a machine's list it already has and
 * gets the whole list in pages, or only what changed since.
 *
 * `muted` answers whether the owner silenced a session; `isUnread` whether its last turn is still unseen.
 */
export function createSessionCatalog({ hosts, send, logoOf, isHidden, isMuted, isUnread, now = Date.now, timers = globalThis, logger = console }) {
  const machines = new Map();
  const clients = new Map();
  let rereadTimer = null;

  const machinesMessage = () => ({ type: 'sessions.machines', machines: hosts.list().map(({ id, label }) => ({ id, label, logo: logoOf({ id, label }) })) });

  const machineOf = (hostId) => {
    if (!machines.has(hostId)) machines.set(hostId, { online: null, readAt: null, answer: null, rows: null, revision: null, asked: 0, answered: 0, reading: null, isStale: false, timer: null });
    return machines.get(hostId);
  };

  const rowsOf = (hostId, { records, summary }) => {
    const summaries = new Map((summary?.sessions ?? []).map((row) => [row.id, row]));
    const projects = new Map((summary?.projects ?? []).map(({ id, label }) => [id, label]));
    const shown = activeRecords(records).filter(({ id }) => !isHidden(hostId, id));
    return new Map(shown.map((record) => {
      const { id, parentID, model, engine, title, directory, time, metadata } = record;
      const summaryRow = summaries.get(id);
      const { notify, turn } = metadata?.openchamber ?? {};
      const row = {
        id,
        ...describeRow({ title, state: summaryRow?.state, updatedAt: summaryRow?.updatedAt ?? time?.updated ?? 0 }),
        project: projects.get(summaryRow?.projectId) || folderName(directory),
        model: model?.id,
        engine,
        parentID: parentID || undefined,
        muted: isMuted(hostId, id, notify) || undefined,
        // A sub-session's end is part of its parent's turn.
        unread: (!parentID && isUnread(hostId, id, turn?.endedAt)) || undefined,
      };
      return [id, { row, text: JSON.stringify(row) }];
    }));
  };

  const deliver = (ws, client, hostId) => {
    const { online, readAt, rows, revision } = machineOf(hostId);
    if (online === null) return;
    const sent = client.sent.get(hostId);
    if (sent && sent.online === online && sent.revision === revision) return;
    client.sent.set(hostId, { online, rows, revision });
    const base = { hostId, label: hosts.labelOf(hostId), online, readAt: readAt ?? undefined, revision: revision ?? undefined };
    if (rows && !sent?.rows && client.have[hostId] !== revision) {
      const all = [...rows.values()].map(({ row }) => row).sort((left, right) => right.updatedAt - left.updatedAt);
      for (let from = 0; from === 0 || from < all.length; from += PAGE_ROWS) {
        send(ws, { type: 'sessions.page', ...base, from, total: all.length, sessions: all.slice(from, from + PAGE_ROWS) });
      }
      return;
    }
    // Without rows of its own the server only says that the machine is away; the client keeps the list it has.
    const before = sent?.rows ?? rows ?? new Map();
    const after = rows ?? new Map();
    send(ws, {
      type: 'sessions.change',
      ...base,
      sessions: [...after].filter(([id, { text }]) => before.get(id)?.text !== text).map(([, { row }]) => row),
      gone: [...before.keys()].filter((id) => !after.has(id)),
    });
  };

  const publish = (hostId) => {
    for (const [ws, client] of clients) deliver(ws, client, hostId);
  };

  const rebuild = (hostId) => {
    const machine = machineOf(hostId);
    if (!machine.answer) return;
    machine.rows = rowsOf(hostId, machine.answer);
    machine.revision = revisionOf(machine.rows);
  };

  const markAway = (hostId) => {
    machineOf(hostId).online = false;
    publish(hostId);
  };

  const read = async (hostId) => {
    const machine = machineOf(hostId);
    if (machine.reading) {
      machine.isStale = true;
      return;
    }
    machine.asked += 1;
    const turn = machine.asked;
    machine.reading = turn;
    machine.isStale = false;
    // An unreachable machine can take many seconds to fail; its last list is shown as old until it answers.
    const slow = timers.setTimeout(() => {
      if (machine.reading === turn) machine.reading = null;
      markAway(hostId);
    }, SLOW_MS);
    try {
      const [records, summary] = await Promise.all([readSessionRecords(hosts, hostId), hosts.getJson(hostId, '/api/sessions/summary')]);
      if (turn > machine.answered) {
        Object.assign(machine, { answered: turn, online: true, readAt: now(), answer: { records, summary } });
        rebuild(hostId);
        publish(hostId);
      }
    } catch (error) {
      logger.warn('[vega] the whole session list was not read:', error.message);
      if (turn > machine.answered && turn === machine.asked) markAway(hostId);
    } finally {
      timers.clearTimeout(slow);
      if (machine.reading === turn) {
        machine.reading = null;
        if (machine.isStale) readSoon(hostId);
      }
    }
  };

  const readSoon = (hostId) => {
    if (clients.size === 0) return;
    const machine = machineOf(hostId);
    machine.timer ??= timers.setTimeout(() => {
      machine.timer = null;
      void read(hostId);
    }, GROUP_MS);
  };

  const readAll = () => {
    for (const { id, online } of hosts.list()) {
      if (!online) markAway(id);
      void read(id);
    }
  };

  // An older machine does not tell of an archive.
  const rereadLater = () => {
    timers.clearTimeout(rereadTimer);
    rereadTimer = timers.setTimeout(() => {
      readAll();
      rereadLater();
    }, REREAD_MS);
  };

  const unwatch = (ws) => {
    clients.delete(ws);
    if (clients.size > 0) return;
    timers.clearTimeout(rereadTimer);
    for (const machine of machines.values()) {
      timers.clearTimeout(machine.timer);
      machine.timer = null;
    }
  };

  return {
    watch(ws, have) {
      const client = { have: Object(have), sent: new Map() };
      clients.set(ws, client);
      send(ws, machinesMessage());
      for (const { id, online } of hosts.list()) {
        if (!online) machineOf(id).online = false;
        // Read, muted and hidden are Vega's own and may have changed while nobody watched.
        rebuild(id);
        deliver(ws, client, id);
      }
      readAll();
      rereadLater();
    },
    unwatch,
    refreshHost(hostId) {
      if (clients.size > 0) void read(hostId);
    },
    /** Vega's own marks changed; the machine has nothing new to say. */
    marksChanged(hostId) {
      if (clients.size === 0 || !hosts.has(hostId)) return;
      rebuild(hostId);
      publish(hostId);
    },
    logosChanged() {
      for (const ws of clients.keys()) send(ws, machinesMessage());
    },
    hostChanged: readSoon,
    onEvent(hostId, { type }) {
      if (changesSessionList(type) || type === 'session.metadata.updated') readSoon(hostId);
    },
    dispose() {
      for (const ws of [...clients.keys()]) unwatch(ws);
    },
  };
}

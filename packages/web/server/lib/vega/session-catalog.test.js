import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionCatalog } from './session-catalog.js';

const NOW = 1_800_000_000_000;

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW }));
afterEach(() => vi.useRealTimers());

const record = (id, fields = {}) => ({ id, title: id, directory: '/iş/site', engine: 'claude', model: { id: 'opus' }, time: { updated: NOW }, ...fields });

const setup = ({ local = [], garden = [], hidden = [] } = {}) => {
  const machines = {
    local: { label: 'Mac', online: true, records: local, states: {} },
    garden: { label: 'Bahçe', online: true, records: garden, states: {} },
  };
  const marks = { muted: new Set(), unread: new Set() };
  const hosts = {
    list: () => Object.entries(machines).map(([id, { label, online }]) => ({ id, label, online })),
    has: (id) => id in machines,
    labelOf: (id) => machines[id].label,
    getJson: vi.fn(async (id, route) => {
      const machine = machines[id];
      if (machine.answers) await machine.answers;
      if (machine.down) throw new Error('unreachable');
      if (route === '/api/sessions/summary') {
        return { projects: [{ id: 'p', label: 'Panel' }], sessions: machine.records.map((row) => ({ id: row.id, state: machine.states[row.id] ?? 'idle', updatedAt: row.time.updated, projectId: row.projectId })) };
      }
      return { data: machine.records, cursor: { next: null } };
    }),
  };
  const phone = { sent: [] };
  const logos = { local: 'icon:laptop' };
  const catalog = createSessionCatalog({
    hosts,
    send: (ws, message) => ws.sent.push(JSON.parse(JSON.stringify(message))),
    logoOf: ({ id }) => logos[id] ?? 'default',
    isHidden: (_host, id) => hidden.includes(id),
    isMuted: (_host, id, notify) => (notify === undefined ? marks.muted.has(id) : !notify),
    isUnread: (_host, id, endedAt = 0) => marks.unread.has(id) || endedAt > NOW,
    logger: { warn() {} },
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const of = (hostId, type) => phone.sent.filter((message) => message.hostId === hostId && (!type || message.type === type));
  return { machines, marks, logos, hosts, phone, catalog, settle, of };
};
const ids = ({ sessions }) => sessions.map(({ id }) => id);

describe('createSessionCatalog', () => {
  it('sends every active session with its project, model and marks, and none of the hidden or archived ones', async () => {
    const { catalog, settle, of, phone, marks } = setup({
      hidden: ['reader'],
      local: [
        record('a', { projectId: 'p', metadata: { openchamber: { notify: false, turn: { endedAt: NOW + 1 } } }, title: 'password=hunter2secret bak' }),
        record('child', { parentID: 'a', metadata: { openchamber: { turn: { endedAt: NOW + 1 } } } }),
        record('old', { time: { updated: 1, archived: 5 } }),
        record('old-child', { parentID: 'old' }),
        record('reader'),
      ],
    });
    marks.muted.add('child');
    catalog.watch(phone, {});
    await settle();
    expect(phone.sent[0]).toEqual({ type: 'sessions.machines', machines: [{ id: 'local', label: 'Mac', logo: 'icon:laptop' }, { id: 'garden', label: 'Bahçe', logo: 'default' }] });
    const [page] = of('local', 'sessions.page');
    expect(page).toMatchObject({ label: 'Mac', online: true, readAt: NOW, from: 0, total: 2 });
    expect(page.sessions[0]).toMatchObject({ id: 'a', status: 'done', updatedAt: NOW, project: 'Panel', model: 'opus', engine: 'claude', muted: true, unread: true });
    expect(page.sessions[1]).toEqual({ id: 'child', title: 'child', status: 'done', updatedAt: NOW, project: 'site', model: 'opus', engine: 'claude', parentID: 'a', muted: true });
    expect(JSON.stringify(phone.sent)).not.toContain('hunter2');
    expect(of('garden', 'sessions.page')).toEqual([expect.objectContaining({ total: 0, sessions: [] })]);
  });

  it('names the machines again when a logo changed, without their sessions', async () => {
    const { catalog, settle, phone, logos } = setup({ local: [record('a')] });
    catalog.watch(phone, {});
    await settle();
    phone.sent.length = 0;
    logos.garden = 'letter';
    catalog.logosChanged();
    await settle();
    expect(phone.sent).toEqual([{ type: 'sessions.machines', machines: [expect.objectContaining({ id: 'local' }), { id: 'garden', label: 'Bahçe', logo: 'letter' }] }]);
  });

  it('sends a long list in pages, the newest first, and follows a host that answers in pages', async () => {
    const { catalog, settle, of, phone, hosts } = setup();
    const all = Array.from({ length: 450 }, (_, index) => record(`s${index}`, { time: { updated: index } }));
    hosts.getJson.mockImplementation(async (_id, route) => {
      if (route === '/api/sessions/summary') return { sessions: [] };
      const from = Number(new URL(route, 'http://x').searchParams.get('cursor') ?? 0);
      return { data: all.slice(from, from + 100), cursor: { next: String(from + 100) } };
    });
    catalog.watch(phone, {});
    await settle();
    const pages = of('local', 'sessions.page');
    expect(pages.map(({ from, total, sessions }) => [from, total, sessions.length])).toEqual([[0, 450, 200], [200, 450, 200], [400, 450, 50]]);
    expect(pages[0].sessions[0].id).toBe('s449');
  });

  it('sends only what changed, and nothing when all is as before', async () => {
    const { catalog, settle, of, phone, machines, hosts } = setup({ local: [record('a'), record('b')] });
    catalog.watch(phone, {});
    await settle();
    const { revision } = of('local').at(-1);
    phone.sent.length = 0;
    catalog.onEvent('local', { type: 'session.text.delta' });
    catalog.onEvent('local', { type: 'session.execution.started' });
    await vi.advanceTimersByTimeAsync(3100);
    expect(phone.sent).toEqual([]);
    machines.local.records = [record('b', { title: 'Yeni ad' }), record('c')];
    hosts.getJson.mockClear();
    catalog.onEvent('local', { type: 'session.renamed' });
    catalog.onEvent('local', { type: 'session.metadata.updated' });
    await vi.advanceTimersByTimeAsync(3100);
    expect(hosts.getJson).toHaveBeenCalledTimes(2);
    expect(phone.sent).toEqual([expect.objectContaining({ type: 'sessions.change', hostId: 'local', gone: ['a'] })]);
    expect(ids(phone.sent[0])).toEqual(['b', 'c']);
    expect(phone.sent[0].revision).not.toBe(revision);
  });

  it.each(['session.archived', 'session.unarchived'])('reads the list again at %s', async (type) => {
    const { catalog, settle, of, phone, machines } = setup({ local: [record('a'), record('b')] });
    catalog.watch(phone, {});
    await settle();
    machines.local.records = [record('b')];
    catalog.onEvent('local', { type });
    await vi.advanceTimersByTimeAsync(3100);
    expect(of('local').at(-1)).toMatchObject({ type: 'sessions.change', gone: ['a'] });
  });

  it('spares a client the list it already has', async () => {
    const { catalog, settle, of, phone } = setup({ local: [record('a')], garden: [record('g')] });
    catalog.watch(phone, {});
    await settle();
    const have = { local: of('local').at(-1).revision, garden: 'eski' };
    const back = { sent: [] };
    catalog.watch(back, have);
    await settle();
    expect(back.sent.slice(1).map(({ type, hostId, sessions }) => [type, hostId, sessions.length])).toEqual([['sessions.change', 'local', 0], ['sessions.page', 'garden', 1]]);
  });

  it('answers for the others at once when a machine is silent, and keeps its last list', async () => {
    const { catalog, settle, of, phone, machines } = setup({ local: [record('a')], garden: [record('g')] });
    catalog.watch(phone, {});
    await settle();
    let answer;
    machines.garden.answers = new Promise((resolve) => { answer = resolve; });
    machines.local.records = [record('a', { title: 'b' })];
    phone.sent.length = 0;
    catalog.hostChanged('garden');
    catalog.hostChanged('local');
    await vi.advanceTimersByTimeAsync(3100);
    expect(of('local')).toHaveLength(1);
    expect(of('garden')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(of('garden')).toEqual([expect.objectContaining({ type: 'sessions.change', online: false, readAt: NOW, sessions: [], gone: [] })]);
    answer();
    await settle();
    expect(of('garden').at(-1)).toMatchObject({ online: true, gone: [] });
  });

  it('never tells of an empty list for a machine it could not read', async () => {
    const { catalog, settle, of, phone, machines } = setup();
    machines.garden.down = true;
    machines.garden.online = false;
    catalog.watch(phone, { garden: 'eski' });
    await settle();
    expect(of('garden')).toEqual([{ type: 'sessions.change', hostId: 'garden', label: 'Bahçe', online: false, sessions: [], gone: [] }]);
  });

  it('shows a new mark at once without asking the machine, and hears of an archive within a minute', async () => {
    const { catalog, settle, phone, machines, marks, hosts } = setup({ local: [record('a'), record('b')] });
    catalog.watch(phone, {});
    await settle();
    phone.sent.length = 0;
    hosts.getJson.mockClear();
    marks.unread.add('a');
    catalog.marksChanged('local');
    expect(phone.sent[0].sessions).toEqual([expect.objectContaining({ id: 'a', unread: true })]);
    expect(hosts.getJson).not.toHaveBeenCalled();
    machines.local.records = [record('a'), record('b', { time: { updated: NOW, archived: NOW } })];
    await vi.advanceTimersByTimeAsync(60_100);
    expect(phone.sent.at(-1).gone).toEqual(['b']);
  });

  it('reads nothing while nobody shows the list', async () => {
    const { catalog, settle, phone, hosts } = setup({ local: [record('a')] });
    catalog.watch(phone, {});
    await settle();
    catalog.unwatch(phone);
    hosts.getJson.mockClear();
    catalog.onEvent('local', { type: 'session.created' });
    catalog.refreshHost('local');
    await vi.advanceTimersByTimeAsync(180_000);
    expect(hosts.getJson).not.toHaveBeenCalled();
  });
});

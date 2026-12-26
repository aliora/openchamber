import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPhoneNotices } from './phone-notices.js';

const NOW = Date.parse('2026-12-26T18:00:00Z');
const LABELS = { local: 'MAIN', mac: 'Mac', msi: 'MSI' };
const quiet = { warn: () => {} };

let folder;
let running;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-notices-'));
  running = [];
});
afterEach(() => {
  for (const { notices } of running) notices.stop();
  vi.useRealTimers();
  fs.rmSync(folder, { recursive: true, force: true });
});

const row = (id, over = {}) => ({ id, title: `İş ${id}`, state: 'idle', updatedAt: NOW, ...over });

const setUp = (over = {}) => {
  const world = {
    sessions: { mac: [row('a')], msi: [], local: [row('brain', { title: 'Vega sohbeti' })] },
    pending: {},
    lines: {},
    records: {},
    outcomes: {},
    jobs: new Set(),
    unreachable: new Set(),
    talking: false,
    atComputer: false,
    sent: [],
    ...over,
  };
  const hosts = {
    has: (id) => id in LABELS,
    labelOf: (id) => LABELS[id],
    async getJson(hostId, route) {
      if (world.unreachable.has(hostId)) throw new Error('fetch failed');
      if (route === '/api/sessions/summary') return { sessions: world.sessions[hostId] };
      const [, id, messages] = route.match(/^\/api\/session\/([^/]+)(\/message)?/);
      return messages ? { data: world.outcomes[id] ?? [] } : { data: { metadata: { openchamber: world.records[id] } } };
    },
  };
  const isBrain = (hostId, id) => hostId === 'local' && id === 'brain';
  const notices = createPhoneNotices({
    hosts,
    file: path.join(folder, 'notices.json'),
    push: async (notice) => {
      if (world.pushFails) throw new Error('apple is away');
      world.sent.push(notice);
    },
    readSession: async ({ hostId, sessionId }) => {
      if (world.unreachable.has(hostId)) return { failed: 'unreachable', pending: null, lines: [] };
      const found = world.sessions[hostId].find(({ id }) => id === sessionId);
      return { title: found?.title, pending: world.pending[sessionId] ?? null, lines: world.lines[sessionId] ?? [] };
    },
    jobOf: (hostId, id) => (world.jobs.has(id) ? { id: `job-${id}` } : undefined),
    isBrain,
    isHidden: (hostId, id) => isBrain(hostId, id) || id === 'hidden',
    isTalking: () => world.talking,
    isAtComputer: () => world.atComputer,
    logger: quiet,
  });
  const app = {
    world,
    notices,
    event: (hostId, type, data) => notices.onEvent(hostId, { type, data }),
    start: (id, hostId = 'mac') => app.event(hostId, 'session.execution.started', { sessionID: id }),
    end: (id, outcome = 'succeeded', more = {}, hostId = 'mac') => app.event(hostId, `session.execution.${outcome}`, { sessionID: id, ...more }),
    async turn(id, outcome, more, hostId) {
      app.start(id, hostId);
      await vi.advanceTimersByTimeAsync(60_000);
      app.end(id, outcome, more, hostId);
      await vi.advanceTimersByTimeAsync(5000);
    },
    bodies: () => world.sent.map(({ sealed }) => sealed.body),
    kinds: () => world.sent.map(({ sealed }) => sealed.data.kind),
  };
  running.push(app);
  return app;
};
const wait = (ms) => vi.advanceTimersByTimeAsync(ms);
const permission = (id = 'p1') => ({ id, kind: 'permission', title: 'bash', detail: 'git push' });
const question = (id = 'f1') => ({ id, kind: 'form', title: 'Dal', questions: [{ key: 'q', text: "Master'a alayım mı?", custom: true }] });

describe('phone notices: turns', () => {
  it('tells a finished turn once, with its machine and one sentence of the result', async () => {
    const app = setUp({ lines: { a: ['Eski satır.', 'Testler geçti, sürüm hazır. Ayrıntısı uzun.'] } });
    await app.turn('a');
    app.end('a');
    await wait(10_000);
    expect(app.world.sent).toHaveLength(1);
    const [notice] = app.world.sent;
    expect(notice.sealed).toEqual({ title: 'İş a · Mac', body: 'Testler geçti, sürüm hazır.', data: { kind: 'finished', hostId: 'mac', sessionId: 'a' } });
    expect(notice.level).toBe('active');
  });

  it('shows the push service no title, session or machine', async () => {
    const app = setUp({ sessions: { mac: [row('ses-secret', { title: 'Gizli iş' })] } });
    await app.turn('ses-secret');
    const { sealed, ...open } = app.world.sent[0];
    expect(sealed.title).toContain('Gizli iş');
    expect(JSON.stringify(open)).not.toMatch(/Gizli|ses-secret|mac/i);
  });

  it('uses the sentence of Vega for its own job and falls back when none comes', async () => {
    const app = setUp({ sessions: { mac: [row('a', { parentID: 'someone' })] }, jobs: new Set(['a']), lines: { a: ['Ham son satır.'] } });
    await app.turn('a');
    expect(app.world.sent).toEqual([]);
    app.notices.jobSummary('mac', 'a', 'Bildirim işi tamam.');
    await wait(1);
    await app.turn('a');
    await wait(8000);
    expect(app.bodies()).toEqual(['Bildirim işi tamam.', 'Ham son satır.']);
  });

  it('says why a turn failed or broke off, and nothing about one the owner stopped', async () => {
    const app = setUp();
    await app.turn('a', 'failed', { error: { message: 'ETIMEDOUT' } });
    await app.turn('a', 'interrupted', { reason: 'crash' });
    await app.turn('a', 'interrupted', { reason: 'user' });
    await app.turn('a', 'interrupted');
    expect(app.bodies()).toEqual(['Mac makinesine ulaşamıyorum; kapalı olabilir ya da ağ yok.', 'İş yarıda kaldı.']);
  });

  it('keeps a turn open over a shutdown of its machine', async () => {
    const app = setUp();
    app.start('a');
    app.end('a', 'interrupted', { reason: 'shutdown' });
    await wait(5000);
    expect(app.world.sent).toEqual([]);
    app.end('a');
    await wait(5000);
    expect(app.kinds()).toEqual(['finished']);
  });

  it('stays silent for sub-sessions, hidden sessions, the chats of Vega and sessions that ask for no notice', async () => {
    const app = setUp({
      sessions: { mac: [row('sub', { parentID: 'a' }), row('hidden'), row('quiet')], local: [row('brain')] },
      records: { quiet: { notify: false } },
    });
    for (const id of ['sub', 'hidden', 'quiet', 'gone']) await app.turn(id);
    await app.turn('brain', 'succeeded', {}, 'local');
    expect(app.world.sent).toEqual([]);
  });

  it('waits for the workers of a manager session', async () => {
    const app = setUp({ sessions: { mac: [row('a'), row('w', { parentID: 'a', state: 'running' })] } });
    await app.turn('a');
    expect(app.world.sent).toEqual([]);
    app.start('w');
    app.world.sessions.mac[1].state = 'idle';
    app.end('w');
    await wait(5000);
    expect(app.world.sent.map(({ sealed }) => sealed.title)).toEqual(['İş a · Mac']);
  });

  it('is silent for the session on the phone screen, only while it is there', async () => {
    const app = setUp();
    const phone = {};
    app.notices.screen(phone, { active: true, hostId: 'mac', sessionId: 'a' });
    await app.turn('a');
    expect(app.world.sent).toEqual([]);
    app.notices.screen(phone, { active: false, hostId: 'mac', sessionId: 'a' });
    await app.turn('a');
    app.notices.screen(phone, { active: true, hostId: 'mac', sessionId: 'a' });
    app.notices.clientLeft(phone);
    await app.turn('a');
    expect(app.world.sent).toHaveLength(2);
  });

  it('is silent while Vega is talking, since it says the result', async () => {
    const app = setUp({ talking: true });
    await app.turn('a');
    expect(app.world.sent).toEqual([]);
  });

  it('comes at the computer too, except for a short turn or when the owner turned that off', async () => {
    const app = setUp({ atComputer: true });
    await app.turn('a');
    app.start('a');
    await wait(5000);
    app.end('a');
    await wait(5000);
    expect(app.world.sent).toHaveLength(1);
    app.notices.configure({ atComputer: false });
    await app.turn('a');
    expect(app.world.sent).toHaveLength(1);
  });

  it('gathers a burst of finishes into one notice after the third', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const app = setUp({ sessions: { mac: ids.map((id) => row(id)) } });
    for (const id of ids) app.start(id);
    for (const id of ids) app.end(id);
    await wait(25_000);
    expect(app.kinds()).toEqual(['finished', 'finished', 'finished', 'several']);
    expect(app.world.sent[3].sealed).toMatchObject({ title: '2 iş bitti', body: 'İş d ve İş e bitti.' });
  });

  it('keeps an ended turn until its machine can be read', async () => {
    const app = setUp();
    app.start('a');
    app.world.unreachable.add('mac');
    app.end('a');
    await wait(10_000);
    app.world.unreachable.clear();
    await wait(30_000);
    expect(app.kinds()).toEqual(['finished']);
  });

  it('goes on after a push that failed', async () => {
    const app = setUp({ pushFails: true });
    await app.turn('a');
    app.world.pushFails = false;
    await app.turn('a');
    expect(app.world.sent).toHaveLength(1);
  });
});

describe('phone notices: scheduled runs', () => {
  it('tells the end of a scheduled run and its start only when the owner wants it', async () => {
    const app = setUp({ records: { a: { kind: 'scheduled' } } });
    await app.turn('a');
    expect(app.kinds()).toEqual(['finished']);
    app.notices.configure({ scheduledStarted: true, scheduled: false });
    await app.turn('a');
    expect(app.kinds()).toEqual(['finished', 'started']);
    expect(app.world.sent[1].level).toBe('passive');
  });
});

describe('phone notices: requests', () => {
  it('tells a permission and a question once each, ahead of everything else', async () => {
    const app = setUp({ pending: { a: permission() } });
    app.event('mac', 'permission.asked', { sessionID: 'a' });
    app.event('mac', 'permission.asked', { sessionID: 'a' });
    await wait(4000);
    app.event('mac', 'permission.asked', { sessionID: 'a' });
    await wait(4000);
    app.world.pending.a = question();
    app.event('mac', 'permission.replied', { sessionID: 'a' });
    await wait(4000);
    expect(app.world.sent.map(({ level }) => level)).toEqual(['time-sensitive', 'time-sensitive']);
    expect(app.bodies()).toEqual(['bash: git push', "Master'a alayım mı?"]);
    expect(app.world.sent[1].sealed.data).toEqual({ kind: 'question', hostId: 'mac', sessionId: 'a', itemId: 'f1', canReply: true });
  });

  it('says nothing about a request that was answered at once', async () => {
    const app = setUp({ pending: { a: permission() } });
    app.event('mac', 'permission.asked', { sessionID: 'a' });
    app.world.pending = {};
    await wait(4000);
    expect(app.world.sent).toEqual([]);
  });

  it('tells a request of a sub-session and one of Vega itself, unless its chat is on the phone', async () => {
    const app = setUp({ sessions: { mac: [row('sub', { parentID: 'a' })], local: [row('brain')] }, pending: { sub: permission(), brain: permission('p2') } });
    app.event('mac', 'permission.asked', { sessionID: 'sub' });
    app.event('local', 'permission.asked', { sessionID: 'brain' });
    await wait(4000);
    expect(app.world.sent.map(({ sealed }) => sealed.title)).toEqual(['İş sub · Mac', 'Vega · MAIN']);
    app.world.pending.brain = permission('p3');
    app.notices.screen({}, { active: true });
    app.event('local', 'permission.asked', { sessionID: 'brain' });
    await wait(4000);
    expect(app.world.sent).toHaveLength(2);
  });

  it('asks again later when the machine could not be read', async () => {
    const app = setUp({ pending: { a: permission() }, unreachable: new Set(['mac']) });
    app.event('mac', 'permission.asked', { sessionID: 'a' });
    await wait(4000);
    app.world.unreachable.clear();
    await wait(30_000);
    expect(app.kinds()).toEqual(['permission']);
  });

  it('tells a page that waits for an answer, not one already answered', async () => {
    const app = setUp();
    app.notices.pageWaiting('mac', 'a', 'tool-1', 'Yerleşim seç');
    app.notices.pageWaiting('mac', 'a', 'tool-2', 'Renk seç');
    app.notices.pageEnded('tool-2');
    await wait(4000);
    expect(app.bodies()).toEqual(['Yerleşim seç']);
  });
});

describe('phone notices: accounts and undelivered jobs', () => {
  it('tells one account limit once, whichever session or machine meets it', async () => {
    const app = setUp({ sessions: { mac: [row('a'), row('b')], msi: [row('c')], local: [row('brain')] } });
    const error = { message: "You've hit your weekly limit · resets Dec 28 at 4pm" };
    await app.turn('a', 'failed', { error });
    await app.turn('b', 'failed', { error });
    await app.turn('c', 'failed', { error }, 'msi');
    await app.turn('brain', 'failed', { error }, 'local');
    expect(app.kinds()).toEqual(['account']);
    expect(app.bodies()[0]).toContain('28 Aralık 16:00');
  });

  it('tells a dropped login of the brain itself', async () => {
    const app = setUp();
    await app.turn('brain', 'failed', { error: { message: 'not logged in' } }, 'local');
    expect(app.world.sent[0].sealed.title).toBe('Hesap girişi düştü · MAIN');
  });

  it('carries the text of a job that did not reach its machine', async () => {
    const app = setUp();
    await app.notices.undelivered({ title: 'Testleri koş', hostId: 'msi', prompt: 'Testleri koş ve yaz', reason: 'MSI makinesine ulaşamıyorum.' });
    expect(app.world.sent[0].sealed).toEqual({
      title: 'İletilemedi: Testleri koş · MSI',
      body: 'MSI makinesine ulaşamıyorum.',
      data: { kind: 'undelivered', draft: 'Testleri koş ve yaz' },
    });
  });
});

describe('phone notices: lost machines and restarts', () => {
  it('tells silently after five minutes that a machine with open work is gone', async () => {
    const app = setUp();
    app.start('a');
    app.notices.disconnected('mac');
    app.notices.disconnected('msi');
    await wait(299_000);
    expect(app.world.sent).toEqual([]);
    await wait(2000);
    expect(app.world.sent).toHaveLength(1);
    expect(app.world.sent[0]).toMatchObject({ level: 'passive', sealed: { title: 'Mac bağlantısı koptu' } });
  });

  it('says nothing when the machine is back in time', async () => {
    const app = setUp({ sessions: { mac: [row('a', { state: 'running' })] } });
    app.start('a');
    app.notices.disconnected('mac');
    await wait(200_000);
    app.notices.connected('mac');
    await wait(400_000);
    expect(app.world.sent).toEqual([]);
  });

  it('does not repeat after a restart what it already told', async () => {
    const world = { pending: { a: permission() } };
    const first = setUp(world);
    first.event('mac', 'permission.asked', { sessionID: 'a' });
    await first.turn('a');
    expect(first.kinds()).toEqual(['permission', 'finished']);
    first.notices.stop();
    const second = setUp({ ...world, sessions: { mac: [row('a', { state: 'waiting-permission' })] } });
    second.notices.connected('mac');
    await wait(60_000);
    expect(second.world.sent).toEqual([]);
  });

  it.each([
    ['succeeded', ['finished']],
    ['failed', ['failed']],
    ['interrupted', []],
  ])('tells a turn that %s while the server was away', async (outcome, kinds) => {
    const first = setUp();
    first.start('a');
    first.notices.stop();
    const second = setUp({ outcomes: { a: [{ type: 'idle', outcome, error: { message: 'patladı' } }] } });
    second.notices.connected('mac');
    await wait(10_000);
    expect(second.kinds()).toEqual(kinds);
  });

  it('takes what already waits on a machine it never saw as known, and tells the next one', async () => {
    const app = setUp({ sessions: { mac: [row('a', { state: 'waiting-permission' })] }, pending: { a: permission() } });
    app.notices.connected('mac');
    await wait(5000);
    expect(app.world.sent).toEqual([]);
    app.world.pending.a = permission('p2');
    app.notices.connected('mac');
    await wait(5000);
    expect(app.kinds()).toEqual(['permission']);
  });

  it('follows a turn that began before the server listened', async () => {
    const app = setUp({ sessions: { mac: [row('a', { state: 'running' })] } });
    app.notices.connected('mac');
    await wait(5000);
    app.world.sessions.mac[0].state = 'idle';
    app.end('a');
    await wait(5000);
    expect(app.kinds()).toEqual(['finished']);
  });
});

describe('phone notices: the choices of the owner', () => {
  it('keeps settings and muted sessions over a restart and ignores what it does not know', async () => {
    const first = setUp();
    first.notices.configure({ hostOffline: false, asks: 'no', unknown: true });
    first.notices.mute({ hostId: 'mac', sessionId: 'a', muted: true });
    first.notices.stop();
    const second = setUp();
    const { settings, muted } = second.notices.state();
    expect(settings).toMatchObject({ hostOffline: false, asks: true });
    expect(settings).not.toHaveProperty('unknown');
    expect(muted).toEqual([{ hostId: 'mac', sessionId: 'a' }]);
    await second.turn('a');
    second.notices.mute({ hostId: 'mac', sessionId: 'a', muted: false });
    await second.turn('a');
    expect(second.world.sent).toHaveLength(1);
  });

  it.each(['{broken', '[]', '{"settings":7,"muted":"a","running":[],"sent":{"x":"y"}}'])('starts from the defaults with a file like %s', (content) => {
    fs.writeFileSync(path.join(folder, 'notices.json'), content);
    const app = setUp();
    expect(app.notices.state().settings).toMatchObject({ asks: true, scheduledStarted: false });
    expect(app.notices.state().muted).toEqual([]);
  });

  it('writes a file only the owner of the server can read', async () => {
    const app = setUp();
    app.start('a');
    expect(fs.statSync(path.join(folder, 'notices.json')).mode & 0o777).toBe(0o600);
  });
});

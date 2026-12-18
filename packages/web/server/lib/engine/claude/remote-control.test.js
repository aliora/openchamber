import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { EngineAccounts } from '../accounts.js';
import { createEngineRegistry } from '../registry.js';
import { registerEngineRoutes } from '../routes.js';
import { LocalSessionStore } from '../store.js';
import { createFakeEngine } from '../test/fake-engine.js';
import { createLeftoverGuard, createRemoteControl, createRemoteControlSettingFile, trustFolder } from './remote-control.js';

const HELP = 'USAGE\n  claude remote-control [options]\n  --spawn <mode>  Spawn mode\n';

const createFakeTimers = () => {
  let clock = 0;
  let nextId = 1;
  const pending = new Map();
  return {
    now: () => clock,
    timers: {
      setTimeout: (callback, delay) => {
        const id = nextId++;
        pending.set(id, { at: clock + delay, callback });
        return id;
      },
      clearTimeout: (id) => { pending.delete(id); },
    },
    advance: async (ms) => {
      clock += ms;
      for (const [id, entry] of [...pending].sort((a, b) => a[1].at - b[1].at)) {
        if (entry.at > clock) continue;
        pending.delete(id);
        entry.callback();
        await settle();
      }
    },
    pendingDelays: () => [...pending.values()].map((entry) => entry.at - clock),
  };
};

const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); await new Promise((resolve) => setTimeout(resolve, 0)); };

const createFakeSpawn = () => {
  const children = [];
  const spawn = (options) => {
    const child = new EventEmitter();
    Object.assign(child, {
      pid: 7000 + children.length,
      options,
      exitCode: null,
      signalCode: null,
      exited: false,
      written: [],
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      stdin: { write: (text) => child.written.push(text) },
      exit: (code = 1, signal = null) => {
        child.exitCode = code;
        child.signalCode = signal;
        child.exited = true;
        child.emit('exit', code, signal);
      },
      print: (text) => child.stdout.emit('data', Buffer.from(text)),
    });
    children.push(child);
    return child;
  };
  const stops = [];
  return { children, stops, spawn, stopChild: (child, { force }) => { stops.push(force); if (!child.stubborn || force) child.exit(null, force ? 'SIGKILL' : 'SIGTERM'); } };
};

describe('managed claude remote-control process', () => {
  let root, project, accounts, setting, processes, clock, auth, installed, help;

  const create = (overrides = {}) => createRemoteControl({
    setting,
    accounts,
    detect: async () => ({ installed }),
    authStatus: async (options) => auth(options),
    probeHelp: async () => help,
    spawn: processes.spawn,
    stopChild: processes.stopChild,
    homeDir: root,
    readSettings: async () => ({ projects: [{ id: 'p1', path: project }], defaultProjectId: 'p1' }),
    timers: clock.timers,
    now: clock.now,
    logger: { warn() {} },
    ...overrides,
  });

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-remote-control-'));
    project = path.join(root, 'project');
    fs.mkdirSync(project);
    accounts = new EngineAccounts({ root: path.join(root, 'engine') });
    setting = createRemoteControlSettingFile(path.join(root, 'engine', 'claude-remote-control.json'));
    processes = createFakeSpawn();
    clock = createFakeTimers();
    auth = () => ({ loggedIn: true, email: 'me@example.com' });
    installed = true;
    help = HELP;
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('stays off by default and starts nothing at server start', async () => {
    const service = create();
    await service.start();
    expect(processes.children).toHaveLength(0);
    expect(service.describe()).toMatchObject({ enabled: false, accountId: 'default', state: 'stopped', pid: null });
  });

  it('starts at server start when the switch is on, in the default project folder, and reports running once serving', async () => {
    setting.save({ enabled: true, accountId: 'default', directory: null });
    const service = create();
    await service.start();
    expect(processes.children).toHaveLength(1);
    const [child] = processes.children;
    expect(child.options.cwd).toBe(project);
    expect(service.describe().state).toBe('starting');
    child.print('[t] Serving /x · Environment ID: env_1\n[t] Code anywhere https://claude.ai/code?environment=env_1\n');
    child.print('    \u001b]8;;https://claude.ai/code/session_1?from=cli\u0007host-name\u001b]8;;\u0007 \u001b[1mready\u001b[0m\n');
    expect(service.describe()).toMatchObject({ state: 'running', pid: child.pid, environmentUrl: 'https://claude.ai/code?environment=env_1', account: { id: 'default', email: 'me@example.com' } });
    expect(service.describe().log.slice(-2)).toEqual(['[t] Code anywhere https://claude.ai/code?environment=env_1', '    host-name ready']);
    const lines = service.describe().log.length;
    child.print('[t] Code anywhere https://claude.ai/code?environment=env_1\n    host-name ready\n');
    expect(service.describe().log).toHaveLength(lines);
  });

  it('answers the one-time consent question once', async () => {
    const service = create();
    await service.update({ enabled: true });
    const [child] = processes.children;
    child.print('Enable Remote Control? (y/n) ');
    child.print('Enable Remote Control? (y/n) ');
    expect(child.written).toEqual(['y\n']);
  });

  it('restarts a process that dies, with growing backoff that resets after a stable run', async () => {
    const service = create();
    await service.update({ enabled: true });
    processes.children[0].exit(1);
    expect(service.describe()).toMatchObject({ state: 'restarting', pid: null });
    expect(clock.pendingDelays()).toEqual([1000]);
    await clock.advance(1000);
    expect(processes.children).toHaveLength(2);
    processes.children[1].exit(1);
    expect(clock.pendingDelays()).toEqual([2000]);
    await clock.advance(2000);
    expect(processes.children).toHaveLength(3);
    await clock.advance(60_000);
    processes.children[2].exit(1);
    expect(clock.pendingDelays()).toEqual([1000]);
    await clock.advance(1000);
    expect(processes.children).toHaveLength(4);
    expect(service.describe().restarts).toBe(3);
  });

  it('stops the process and cancels restarts when the switch goes off', async () => {
    const service = create();
    await service.update({ enabled: true });
    const [child] = processes.children;
    await service.update({ enabled: false });
    expect(child.exited).toBe(true);
    expect(service.describe()).toMatchObject({ enabled: false, state: 'stopped', pid: null });
    expect(clock.pendingDelays()).toEqual([]);
    await clock.advance(120_000);
    expect(processes.children).toHaveLength(1);
    expect(setting.read().enabled).toBe(false);
  });

  it('restarts after a spawn that fails without a process', async () => {
    const service = create();
    await service.update({ enabled: true });
    const [child] = processes.children;
    child.pid = undefined;
    child.emit('error', new Error('spawn claude ENOENT'));
    expect(service.describe()).toMatchObject({ state: 'restarting', pid: null });
    expect(service.describe().log.at(-1)).toBe('spawn claude ENOENT');
    await clock.advance(1000);
    expect(processes.children).toHaveLength(2);
  });

  it('kills a process that ignores the stop signal before the switch reports stopped', async () => {
    const service = create();
    await service.update({ enabled: true });
    const [child] = processes.children;
    child.stubborn = true;
    const stopped = service.update({ enabled: false });
    await settle();
    await clock.advance(5000);
    await stopped;
    expect(processes.stops).toEqual([false, true]);
    expect(child.signalCode).toBe('SIGKILL');
  });

  it('stops a pending restart when the switch goes off between crashes', async () => {
    const service = create();
    await service.update({ enabled: true });
    processes.children[0].exit(1);
    await service.update({ enabled: false });
    await clock.advance(120_000);
    expect(processes.children).toHaveLength(1);
  });

  it('stops the process on server shutdown and keeps the switch on for the next start', async () => {
    const service = create();
    await service.update({ enabled: true });
    await service.shutdown();
    expect(processes.children[0].exited).toBe(true);
    await clock.advance(120_000);
    expect(processes.children).toHaveLength(1);
    expect(setting.read().enabled).toBe(true);
    const next = create();
    await next.start();
    expect(processes.children).toHaveLength(2);
  });

  it('does not retry what the CLI refuses and says why', async () => {
    const service = create();
    await service.update({ enabled: true });
    processes.children[0].print("Error: Remote Control is disabled by your organization's policy. Contact your organization admin for access.\n");
    processes.children[0].exit(1);
    expect(service.describe()).toMatchObject({ state: 'blocked', reason: 'org-policy' });
    await clock.advance(120_000);
    expect(processes.children).toHaveLength(1);
  });

  it('reports a missing CLI, an old CLI, a signed-out account and the home folder without spawning', async () => {
    const reasons = [];
    installed = false;
    reasons.push((await create().update({ enabled: true })).reason);
    installed = true;
    help = 'USAGE\n  claude remote-control\n';
    reasons.push((await create().restart()).reason);
    help = HELP;
    auth = () => ({ loggedIn: false });
    reasons.push((await create().restart()).reason);
    auth = () => ({ loggedIn: true });
    setting.save({ enabled: true, accountId: 'default', directory: root });
    reasons.push((await create().restart()).reason);
    setting.save({ enabled: true, accountId: 'default', directory: path.join(root, 'missing') });
    reasons.push((await create().restart()).reason);
    expect(reasons).toEqual(['cli-missing', 'cli-too-old', 'signed-out', 'home-folder', 'folder-missing']);
    expect(processes.children).toHaveLength(0);
  });

  it('runs a named account in its own CLAUDE_CONFIG_DIR and relaunches when the pinned account changes', async () => {
    const work = accounts.create('claude', 'Work');
    const seen = [];
    auth = (options) => { seen.push(options); return { loggedIn: true, email: 'work@example.com' }; };
    const service = create();
    await service.update({ enabled: true, accountId: work.id });
    expect(processes.children[0].options.env.CLAUDE_CONFIG_DIR).toBe(accounts.home('claude', work.id));
    expect(seen[0].isolated).toBe(true);
    expect(service.describe().account).toMatchObject({ id: work.id, label: 'Work', email: 'work@example.com' });
    await service.update({ accountId: 'default' });
    expect(processes.children).toHaveLength(2);
    expect(processes.children[0].exited).toBe(true);
    expect(processes.children[1].options.env.CLAUDE_CONFIG_DIR).toBe(process.env.CLAUDE_CONFIG_DIR);
  });

  it('rejects an unknown account and a relative folder without saving them', async () => {
    const service = create();
    await expect(service.update({ enabled: true, accountId: '00000000-0000-4000-8000-000000000000' })).rejects.toThrow('Unknown account');
    await expect(service.update({ enabled: true, directory: 'relative/path' })).rejects.toThrow('absolute');
    expect(setting.read()).toEqual({ enabled: false, accountId: 'default', directory: null });
  });
});

describe('remote control and the active account', () => {
  let root, accounts, server, url, shutdown, processes, service;
  const request = async (route, method = 'GET', body) => {
    const res = await fetch(`${url}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-remote-control-routes-'));
    fs.mkdirSync(path.join(root, 'project'));
    accounts = new EngineAccounts({ root });
    processes = createFakeSpawn();
    service = createRemoteControl({
      setting: createRemoteControlSettingFile(path.join(root, 'claude-remote-control.json')),
      accounts,
      detect: async () => ({ installed: true }),
      authStatus: async () => ({ loggedIn: true, email: 'pinned@example.com' }),
      probeHelp: async () => HELP,
      spawn: processes.spawn,
      stopChild: processes.stopChild,
      homeDir: root,
      readSettings: async () => ({ projects: [{ id: 'p', path: path.join(root, 'project') }], defaultProjectId: 'p' }),
    });
    const app = express();
    app.use(express.json());
    ({ shutdown } = registerEngineRoutes(app, {
      registry: createEngineRegistry([createFakeEngine({ id: 'claude' }), createFakeEngine({ id: 'codex' })]),
      accounts,
      store: new LocalSessionStore({ storagePath: path.join(root, 'sessions.json') }),
      remoteControl: service,
    }));
    server = app.listen(0);
    url = `http://127.0.0.1:${server.address().port}`;
  });
  afterEach(async () => { await shutdown(); server.close(); fs.rmSync(root, { recursive: true, force: true }); });

  it('keeps the same process when the active Claude or Codex account changes', async () => {
    const pinned = accounts.create('claude', 'Pinned');
    const other = accounts.create('claude', 'Other');
    const codex = accounts.create('codex', 'Codex work');
    const turnedOn = await request('/api/engines/claude/remote-control', 'PUT', { enabled: true, accountId: pinned.id });
    expect(turnedOn.status).toBe(200);
    const pid = turnedOn.body.pid;
    expect(pid).toBeNumber();

    expect((await request(`/api/engines/claude/accounts/${other.id}/default`, 'POST')).status).toBe(200);
    expect((await request(`/api/engines/codex/accounts/${codex.id}/default`, 'POST')).status).toBe(200);
    expect((await request('/api/engines/claude/accounts/default/default', 'POST')).status).toBe(200);

    const after = await request('/api/engines/claude/remote-control');
    expect(after.body).toMatchObject({ enabled: true, accountId: pinned.id, pid, state: 'starting', restarts: 0 });
    expect(processes.children).toHaveLength(1);
    expect(processes.children[0].exited).toBe(false);
    expect(processes.children[0].options.env.CLAUDE_CONFIG_DIR).toBe(accounts.home('claude', pinned.id));
  });

  it('stops the process when the switch goes off over the API and on server shutdown', async () => {
    await request('/api/engines/claude/remote-control', 'PUT', { enabled: true });
    const off = await request('/api/engines/claude/remote-control', 'PUT', { enabled: false });
    expect(off.body).toMatchObject({ enabled: false, state: 'stopped', pid: null });
    expect(processes.children[0].exited).toBe(true);
    await request('/api/engines/claude/remote-control', 'PUT', { enabled: true });
    await shutdown();
    expect(processes.children[1].exited).toBe(true);
    shutdown = async () => {};
  });

  it('trusts the folder in the pinned profile and relaunches', async () => {
    const pinned = accounts.create('claude', 'Pinned');
    await request('/api/engines/claude/remote-control', 'PUT', { enabled: true, accountId: pinned.id });
    const trusted = await request('/api/engines/claude/remote-control/trust-folder', 'POST');
    expect(trusted.status).toBe(200);
    const profile = JSON.parse(fs.readFileSync(path.join(accounts.home('claude', pinned.id), '.claude.json'), 'utf8'));
    expect(profile.projects[path.join(root, 'project')].hasTrustDialogAccepted).toBe(true);
    expect(processes.children).toHaveLength(2);
  });
});

describe('remote control helpers', () => {
  let root;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-remote-control-helpers-')); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('stops a remote-control process a previous server left, and nothing else', () => {
    const killed = [];
    const file = path.join(root, 'rc.pid');
    const guard = createLeftoverGuard(file, { readCommandLine: (pid) => (pid === 11 ? '/usr/bin/node /x/claude remote-control' : '/usr/bin/vim'), kill: (pid) => killed.push(pid) });
    guard.record(11);
    expect(guard.stopLeftover()).toBe(true);
    guard.record(12);
    expect(guard.stopLeftover()).toBe(false);
    expect(guard.stopLeftover()).toBe(false);
    expect(killed).toEqual([11]);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('keeps other trust entries and refuses the home folder', () => {
    fs.writeFileSync(path.join(root, '.claude.json'), JSON.stringify({ projects: { '/a': { hasTrustDialogAccepted: true, x: 1 } }, other: true }));
    trustFolder({ configDir: root, directory: '/b', homeDir: '/home/me' });
    const data = JSON.parse(fs.readFileSync(path.join(root, '.claude.json'), 'utf8'));
    expect(data).toMatchObject({ other: true, projects: { '/a': { x: 1 }, '/b': { hasTrustDialogAccepted: true } } });
    expect(() => trustFolder({ configDir: root, directory: '/home/me', homeDir: '/home/me' })).toThrow('home folder');
  });
});

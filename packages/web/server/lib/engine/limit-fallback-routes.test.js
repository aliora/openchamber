import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EngineAccounts } from './accounts.js';
import { CONTINUE_PROMPT } from './limit-fallback.js';
import { registerEngineRoutes } from './routes.js';
import { createEngineRegistry } from './registry.js';
import { LocalSessionStore } from './store.js';
import { createFakeEngine } from './test/fake-engine.js';

const limitText = (seconds) => `You've hit your limit · resets in ${seconds} seconds`;

describe('limit fallback across accounts and engines', () => {
  let root, accounts, store, claude, codex, server, url, shutdown, settings, limited, resetSeconds, notices;

  const request = async (route, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(`${url}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const until = async (check) => {
    for (let attempt = 0; attempt < 150 && !(await check()); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const stateOf = async (id) => (await store.getSession(id)).metadata?.openchamber?.limitFallback;
  const accountOf = (proc) => proc.options.env?.CLAUDE_CONFIG_DIR ?? proc.options.env?.CODEX_HOME ?? 'default';
  const turns = () => [...claude.processes, ...codex.processes].flatMap((proc) => proc.sent.map((text) => ({ account: accountOf(proc), text })));

  const reply = (text, proc) => {
    if (limited.has(accountOf(proc))) {
      proc.emit('turn.completed', { outcome: 'failed', usage: {}, error: { type: 'EngineTurnFailed', message: limitText(resetSeconds) } });
      return;
    }
    proc.emit('text.delta', { text: `echo: ${text}` });
    proc.emit('turn.completed', { outcome: 'succeeded', usage: { input: 1, output: 1 } });
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-limit-fallback-'));
    accounts = new EngineAccounts({ root });
    store = new LocalSessionStore({ storagePath: path.join(root, 'sessions.json') });
    claude = createFakeEngine({ id: 'claude', reply });
    codex = createFakeEngine({ id: 'codex', reply });
    // Codex has no "ask" rung: a session asking on Claude must land on the stricter "read".
    codex.permissionModes = ['read', 'yolo'];
    codex.permissionModeTiers = { read: 'read', yolo: 'full' };
    codex.defaultPermissionMode = 'yolo';
    for (const adapter of [claude, codex]) adapter.readAccountModels = async () => adapter.modelCatalog();
    limited = new Set();
    resetSeconds = 7200;
    notices = [];
    settings = { limitFallback: { enabled: true, scope: 'all', order: [], returnOnReset: false, notify: true } };
    const app = express();
    app.use(express.json());
    ({ shutdown } = registerEngineRoutes(app, {
      registry: createEngineRegistry([claude, codex]),
      accounts,
      store,
      readSettings: async () => settings,
      notifyLimitFallback: (event) => notices.push(event),
    }));
    server = app.listen(0);
    url = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    await shutdown();
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const personalAccount = () => {
    const personal = accounts.create('claude', 'Kişisel');
    return { personal, home: accounts.home('claude', personal.id) };
  };

  it('moves a session at its limit to the next account and continues it there', async () => {
    const { personal, home } = personalAccount();
    settings.limitFallback.order = [{ engine: 'claude', accountId: 'default' }, { engine: 'claude', accountId: personal.id }];
    limited.add('default');
    const session = await store.createSession({ engine: 'claude', cwd: root, model: 'fast', permissionMode: 'ask' });

    expect((await request(`/api/session/${session.id}/prompt`, { text: 'work' })).status).toBe(200);
    await until(async () => turns().some((turn) => turn.account === home));

    const moved = await store.getSession(session.id);
    expect([moved.engine, moved.accountId, moved.permissionMode]).toEqual(['claude', personal.id, 'ask']);
    expect(turns()).toEqual([{ account: 'default', text: 'work' }, { account: home, text: expect.stringContaining(CONTINUE_PROMPT) }]);
    const state = await stateOf(session.id);
    expect(state.last).toMatchObject({ kind: 'switched', from: { accountId: 'default' }, to: { accountId: personal.id, label: 'Kişisel' } });
    expect(state.last.resetAt).toBeGreaterThan(Date.now() + 7000 * 1000);
    expect(notices.map((notice) => notice.kind)).toEqual(['switched']);

    const staleCopy = { openchamber: { turn: { endedAt: 1, durationMs: 1 } } };
    expect((await request(`/api/session/${session.id}`, { metadata: staleCopy }, 'PATCH')).status).toBe(204);
    expect((await stateOf(session.id)).last.kind).toBe('switched');
    expect((await store.getSession(session.id)).metadata.openchamber.turn).toEqual(staleCopy.openchamber.turn);
  });

  it('never raises the permission mode when the next entry is another engine', async () => {
    settings.limitFallback.order = [{ engine: 'claude', accountId: 'default' }, { engine: 'codex', accountId: 'default' }];
    limited.add('default');
    const session = await store.createSession({ engine: 'claude', cwd: root, model: 'fast', permissionMode: 'ask' });

    await request(`/api/session/${session.id}/prompt`, { text: 'work' });
    await until(async () => (await store.getSession(session.id)).engine === 'codex');

    const moved = await store.getSession(session.id);
    expect([moved.engine, moved.permissionMode, moved.model]).toEqual(['codex', 'read', 'fast']);
  });

  it('stops and says when the first account resets once every account is out, without looping', async () => {
    const { personal } = personalAccount();
    settings.limitFallback.order = [{ engine: 'claude', accountId: 'default' }, { engine: 'claude', accountId: personal.id }];
    limited.add('default');
    limited.add(accounts.home('claude', personal.id));
    const session = await store.createSession({ engine: 'claude', cwd: root, model: 'fast', permissionMode: 'ask' });

    await request(`/api/session/${session.id}/prompt`, { text: 'work' });
    await until(async () => (await stateOf(session.id))?.last?.kind === 'exhausted');
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(turns()).toHaveLength(2);
    expect((await stateOf(session.id)).last.kind).toBe('exhausted');
    expect((await store.getSession(session.id)).accountId).toBe(personal.id);
    expect(notices.map((notice) => notice.kind)).toEqual(['switched', 'exhausted']);
    expect((await store.getSession(session.id)).metadata.openchamber.autoResume.resumeAt).toBeGreaterThan(Date.now());
  });

  it('goes back to the first account once its limit resets', async () => {
    const { personal } = personalAccount();
    settings.limitFallback.order = [{ engine: 'claude', accountId: 'default' }, { engine: 'claude', accountId: personal.id }];
    settings.limitFallback.returnOnReset = true;
    resetSeconds = 1;
    limited.add('default');
    const session = await store.createSession({ engine: 'claude', cwd: root, model: 'fast', permissionMode: 'ask' });

    await request(`/api/session/${session.id}/prompt`, { text: 'work' });
    await until(async () => (await stateOf(session.id))?.last?.kind === 'switched');
    limited.clear();
    await until(async () => (await stateOf(session.id))?.last?.kind === 'returned');

    const back = await store.getSession(session.id);
    expect([back.accountId, back.permissionMode]).toEqual(['default', 'ask']);
    expect((await stateOf(session.id))).toMatchObject({ origin: null, returnAt: null, last: { kind: 'returned', to: { accountId: 'default' } } });
  });

  it('goes back to the first account at its own reset, not a later account\'s', async () => {
    const { personal, home } = personalAccount();
    const spare = accounts.create('claude', 'Yedek');
    settings.limitFallback.order = [{ engine: 'claude', accountId: 'default' }, { engine: 'claude', accountId: personal.id }, { engine: 'claude', accountId: spare.id }];
    settings.limitFallback.returnOnReset = true;
    resetSeconds = 2;
    limited.add('default');
    const session = await store.createSession({ engine: 'claude', cwd: root, model: 'fast', permissionMode: 'ask' });

    await request(`/api/session/${session.id}/prompt`, { text: 'work' });
    await until(async () => (await stateOf(session.id))?.last?.to?.accountId === personal.id);
    resetSeconds = 7200;
    limited.add(home);
    await request(`/api/session/${session.id}/prompt`, { text: 'more' });
    await until(async () => (await stateOf(session.id))?.last?.to?.accountId === spare.id);

    expect((await stateOf(session.id)).returnAt).toBeLessThan(Date.now() + 60 * 1000);
    limited.clear();
    await until(async () => (await stateOf(session.id))?.last?.kind === 'returned');
    expect((await store.getSession(session.id)).accountId).toBe('default');
  });

  it('leaves sessions alone with the setting off, or outside "only Vega"', async () => {
    const { personal } = personalAccount();
    settings.limitFallback.order = [{ engine: 'claude', accountId: 'default' }, { engine: 'claude', accountId: personal.id }];
    limited.add('default');
    settings.limitFallback.enabled = false;
    const off = await store.createSession({ engine: 'claude', cwd: root, model: 'fast' });
    await request(`/api/session/${off.id}/prompt`, { text: 'work' });
    await until(async () => Boolean((await store.getSession(off.id)).metadata?.openchamber?.autoResume));
    expect((await store.getSession(off.id)).accountId).toBe('default');

    settings.limitFallback.enabled = true;
    settings.limitFallback.scope = 'vega';
    const user = await store.createSession({ engine: 'claude', cwd: root, model: 'fast' });
    await request(`/api/session/${user.id}/prompt`, { text: 'work' });
    await until(async () => Boolean((await store.getSession(user.id)).metadata?.openchamber?.autoResume));
    expect((await store.getSession(user.id)).accountId).toBe('default');

    const vega = await store.createSession({ engine: 'claude', cwd: root, model: 'fast' });
    await store.updateSession(vega.id, { lean: true });
    await request(`/api/session/${vega.id}/prompt`, { text: 'work' });
    await until(async () => (await store.getSession(vega.id)).accountId === personal.id);
    expect((await stateOf(vega.id)).last.kind).toBe('switched');
  });

  it('tells Vega which account a new session should start on, so its own accounts file is not needed', async () => {
    const { personal } = personalAccount();
    settings.limitFallback.order = [{ engine: 'claude', accountId: 'default' }, { engine: 'claude', accountId: personal.id }];
    expect((await request('/api/engines/claude/limit-fallback/account?preferred=default')).body.accountId).toBe('default');

    limited.add('default');
    const session = await store.createSession({ engine: 'claude', cwd: root, model: 'fast' });
    await request(`/api/session/${session.id}/prompt`, { text: 'work' });
    await until(async () => (await stateOf(session.id))?.last?.kind === 'switched');

    const picked = await request('/api/engines/claude/limit-fallback/account?preferred=default');
    expect(picked.body.accountId).toBe(personal.id);
    expect(Object.keys(picked.body.limits)).toEqual(['claude:default']);
    expect(fs.existsSync(path.join(root, 'limit-marks.json'))).toBe(true);
  });
});

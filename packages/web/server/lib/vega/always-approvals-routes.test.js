import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { internalAuthHeaders } from '../ui-auth/internal-credential.js';
import { registerVegaAlwaysApprovalsRoutes } from './always-approvals-routes.js';

const servers = [];

const fakeRuntime = () => {
  let rules = [{ id: 'a' }, { id: 'b' }];
  return {
    listAlwaysApprovals: vi.fn(() => rules),
    revokeAlwaysApproval: vi.fn((id) => {
      rules = rules.filter((rule) => rule.id !== id);
    }),
  };
};

const start = async ({ scope = 'local', runtime = fakeRuntime() } = {}) => {
  const app = express();
  registerVegaAlwaysApprovalsRoutes(app, { tunnelAuthController: { classifyRequestScope: () => scope }, getVegaRuntime: () => runtime });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  servers.push(server);
  const call = (method, suffix = '', headers = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/vega/always-approvals${suffix}`, { method, headers });
  return { runtime, call };
};

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

describe('/api/vega/always-approvals', () => {
  it('lists the rules and answers a removal with what is left', async () => {
    const { runtime, call } = await start();
    expect(await (await call('GET')).json()).toEqual({ rules: [{ id: 'a' }, { id: 'b' }] });
    const removed = await call('DELETE', '/a');
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ rules: [{ id: 'b' }] });
    expect(runtime.revokeAlwaysApproval).toHaveBeenCalledWith('a');
  });

  it('answers a rule another device already removed with the current list', async () => {
    const { call } = await start();
    const response = await call('DELETE', '/gone');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ rules: [{ id: 'a' }, { id: 'b' }] });
  });

  it.each([
    ["Vega's own loopback credential", 'local', internalAuthHeaders()],
    ['a tunnel link', 'tunnel', {}],
    ['an unknown public address', 'unknown-public', {}],
  ])('refuses %s', async (_who, scope, headers) => {
    const { runtime, call } = await start({ scope });
    expect((await call('GET', '', headers)).status).toBe(403);
    expect((await call('DELETE', '/a', headers)).status).toBe(403);
    expect(runtime.revokeAlwaysApproval).not.toHaveBeenCalled();
  });

  it('answers 503 while Vega is off', async () => {
    const { call } = await start({ runtime: null });
    expect((await call('GET')).status).toBe(503);
  });

  it('answers a failure with its message masked', async () => {
    const runtime = { ...fakeRuntime(), revokeAlwaysApproval: () => { throw new Error('write failed token=abc123'); } };
    const { call } = await start({ runtime });
    const response = await call('DELETE', '/a');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'write failed token=***' });
  });
});

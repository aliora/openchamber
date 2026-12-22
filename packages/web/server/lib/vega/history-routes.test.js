import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { internalAuthHeaders } from '../ui-auth/internal-credential.js';
import { registerVegaHistoryRoutes } from './history-routes.js';

const servers = [];

const start = async ({ scope = 'local', runtime = { clearHistory: vi.fn(async () => {}) } } = {}) => {
  const app = express();
  registerVegaHistoryRoutes(app, { tunnelAuthController: { classifyRequestScope: () => scope }, getVegaRuntime: () => runtime });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  servers.push(server);
  const clear = (headers = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/vega/history`, { method: 'DELETE', headers });
  return { runtime, clear };
};

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

describe('DELETE /api/vega/history', () => {
  it('clears the history for the owner', async () => {
    const { runtime, clear } = await start();
    const response = await clear();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(runtime.clearHistory).toHaveBeenCalledTimes(1);
  });

  it("refuses Vega's own loopback credential", async () => {
    const { runtime, clear } = await start();
    const response = await clear(internalAuthHeaders());
    expect(response.status).toBe(403);
    expect(runtime.clearHistory).not.toHaveBeenCalled();
  });

  it.each(['tunnel', 'unknown-public'])('refuses a request from the %s scope', async (scope) => {
    const { runtime, clear } = await start({ scope });
    expect((await clear()).status).toBe(403);
    expect(runtime.clearHistory).not.toHaveBeenCalled();
  });

  it('answers a failure with its message masked', async () => {
    const { clear } = await start({ runtime: { clearHistory: async () => Promise.reject(new Error('rm failed token=abc123')) } });
    const response = await clear();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'rm failed token=***' });
  });
});

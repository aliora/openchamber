import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EngineAccounts } from '../engine/accounts.js';
import { registerQuotaRoutes } from './routes.js';

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const fixture = ({ limitReset, onLimitReset, limitResetClaims, claimClaudeLimitReset } = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quota-accounts-'));
  roots.push(root);
  const accounts = new EngineAccounts({ root });
  const handlers = new Map();
  const calls = [];
  const providerListCalls = [];
  registerQuotaRoutes({
    get: (route, handler) => handlers.set(route, handler),
    post: (route, handler) => handlers.set(`POST ${route}`, handler),
  }, {
    accounts,
    onLimitReset,
    limitResetClaims,
    getQuotaProviders: async () => ({
      claimClaudeLimitReset,
      listConfiguredQuotaProviders: async (optionsByProvider) => {
        providerListCalls.push(optionsByProvider);
        return Object.keys(optionsByProvider ?? {});
      },
      fetchQuotaForProvider: async (providerId, scope) => {
        calls.push({ providerId, scope });
        return { providerId, ok: true, configured: true, usage: { windows: {} }, limitReset };
      },
    }),
  });
  const request = async (providerId, accountId) => {
    let body;
    let status = 200;
    const res = { json: (next) => { body = next; }, status: (next) => { status = next; return res; } };
    await handlers.get('/api/quota/:providerId')({ params: { providerId }, query: { accountId } }, res);
    return { body, status };
  };
  const terminalCommand = async (accountId) => {
    let status = 200;
    const res = { json: () => {}, status: (next) => { status = next; return res; } };
    await handlers.get('/api/quota/claude/limit-reset/terminal-command')({ query: { accountId } }, res);
    return { status };
  };
  const sendLimitReset = async (requestBody) => {
    let body;
    let status = 200;
    const res = { json: (next) => { body = next; }, status: (next) => { status = next; return res; } };
    await handlers.get('POST /api/quota/claude/limit-reset')({ body: requestBody }, res);
    return { body, status };
  };
  const requestProviders = async () => {
    let body;
    let status = 200;
    const res = { json: (next) => { body = next; }, status: (next) => { status = next; return res; } };
    await handlers.get('/api/quota/providers')({}, res);
    return { body, status };
  };
  return { accounts, request, requestProviders, terminalCommand, sendLimitReset, calls, providerListCalls };
};

describe('quota account scope', () => {
  it('passes accountId and isolated configDir for an explicit named profile', async () => {
    const f = fixture();
    const profile = f.accounts.create('codex', 'Work');
    const { body } = await f.request('codex', profile.id);
    expect(body).toMatchObject({ accountId: profile.id, ok: true, configured: true });
    expect(f.calls).toEqual([{
      providerId: 'codex',
      scope: { accountId: profile.id, configDir: f.accounts.home('codex', profile.id) },
    }]);
  });

  it('resolves the saved default and permits an explicit ambient profile', async () => {
    const f = fixture();
    const profile = f.accounts.create('claude', 'Personal');
    f.accounts.setDefault('claude', profile.id);
    expect((await f.request('claude')).body).toMatchObject({ accountId: profile.id, ok: true });
    expect(f.calls[0]).toEqual({
      providerId: 'claude',
      scope: { accountId: profile.id, configDir: f.accounts.home('claude', profile.id) },
    });
    expect((await f.request('claude', 'default')).body).toMatchObject({ accountId: 'default', ok: true });
    expect(f.calls[1]).toEqual({ providerId: 'claude', scope: undefined });
  });

  it('passes saved default named account scopes when listing configured providers', async () => {
    const f = fixture();
    const profile = f.accounts.create('claude', 'Personal');
    f.accounts.setDefault('claude', profile.id);
    const { body, status } = await f.requestProviders();
    expect(status).toBe(200);
    expect(body.providers).toEqual(['claude']);
    expect(f.providerListCalls[0]).toEqual({
      claude: { accountId: profile.id, configDir: f.accounts.home('claude', profile.id) },
    });
  });

  it('hands an account\'s limit reset to the notice, and nothing when there is none', async () => {
    const notices = [];
    const onLimitReset = (notice) => { notices.push(notice); };
    const limitReset = { grantId: 'reset-1', expiresAt: null, weeklyResetsAt: null };
    const f = fixture({ limitReset, onLimitReset, limitResetClaims: { withClaimStatus: async (_accountId, reset) => reset } });
    const profile = f.accounts.create('claude', 'Work');
    expect((await f.request('claude', profile.id)).body).toMatchObject({ accountId: profile.id, limitReset });
    await f.request('claude', 'default');
    expect(notices.map(({ account }) => [account.id, account.label])).toEqual([[profile.id, 'Work'], ['default', 'Default']]);

    await fixture({ onLimitReset }).request('claude', 'default');
    expect(notices).toHaveLength(2);
  });

  it('marks a reset whose earlier request has no clear answer and does not announce it', async () => {
    const notices = [];
    const f = fixture({
      limitReset: { grantId: 'reset-1', status: 'ready' },
      onLimitReset: async (notice) => { notices.push(notice); },
      limitResetClaims: { withClaimStatus: async (_accountId, reset) => ({ ...reset, status: 'unconfirmed' }) },
    });
    expect((await f.request('claude', 'default')).body.limitReset.status).toBe('unconfirmed');
    expect(notices).toEqual([]);
  });

  it('uses the limit reset only for a named account and grant', async () => {
    const claimed = [];
    const limitResetClaims = {};
    const f = fixture({
      limitResetClaims,
      claimClaudeLimitReset: async (scope, request) => { claimed.push({ scope, request }); return { outcome: 'reset' }; },
    });
    const profile = f.accounts.create('claude', 'Work');
    for (const body of [undefined, {}, { grantId: 'reset-1' }, { accountId: profile.id }]) {
      expect((await f.sendLimitReset(body)).status).toBe(400);
    }
    expect((await f.sendLimitReset({ accountId: 'missing', grantId: 'reset-1' })).status).toBeGreaterThanOrEqual(400);
    expect((await f.sendLimitReset({ accountId: { id: 'default' }, grantId: 'reset-1' })).status).toBeGreaterThanOrEqual(400);
    expect(claimed).toEqual([]);

    expect(await f.sendLimitReset({ accountId: profile.id, grantId: 'reset-1' })).toEqual({ status: 200, body: { outcome: 'reset' } });
    expect(claimed).toHaveLength(1);
    expect(claimed[0].scope.accountId).toBe(profile.id);
    expect(claimed[0].request).toEqual({ grantId: 'reset-1', claims: limitResetClaims });
  });

  it('names the terminal command only for a known account', async () => {
    const f = fixture();
    expect((await f.terminalCommand(undefined)).status).toBe(400);
    expect((await f.terminalCommand('missing')).status).toBe(404);
    expect((await f.terminalCommand({ id: 'default' })).status).toBe(404);
  });

  it('fails closed when registry metadata is unreadable', async () => {
    const f = fixture();
    fs.writeFileSync(f.accounts.file, '{broken');
    expect((await f.request('codex')).status).toBe(503);
    expect((await f.requestProviders()).status).toBe(503);
    expect(f.calls).toHaveLength(0);
  });
});

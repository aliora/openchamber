import { EngineAccounts } from '../engine/accounts.js';
import { limitResetTerminalCommand } from './limit-reset-terminal.js';

const SCOPED_PROVIDERS = ['claude', 'codex', 'antigravity'];

const resolveProviderScope = (accounts, providerId, requestedAccountId) => {
  if (!SCOPED_PROVIDERS.includes(providerId)) return { accountId: 'default', configDir: undefined };
  const account = accounts.resolve(providerId, requestedAccountId);
  if (account.id === 'default') return { accountId: account.id, configDir: undefined };
  const scope = { accountId: account.id, configDir: accounts.home(providerId, account.id) };
  return providerId === 'antigravity' ? { ...scope, env: accounts.environment(providerId, account.id) } : scope;
};

export function registerQuotaRoutes(app, { getQuotaProviders, accounts = new EngineAccounts(), onLimitReset, limitResetClaims }) {
  app.get('/api/quota/providers', async (_req, res) => {
    try {
      const optionsByProvider = {};
      for (const providerId of SCOPED_PROVIDERS) {
        const scope = resolveProviderScope(accounts, providerId);
        if (scope.configDir) optionsByProvider[providerId] = scope;
      }
      const { listConfiguredQuotaProviders } = await getQuotaProviders();
      res.json({ providers: await listConfiguredQuotaProviders(optionsByProvider) });
    } catch (error) {
      console.error('Failed to list quota providers:', error);
      res.status(error.status || 500).json({ error: error.message || 'Failed to list quota providers' });
    }
  });

  app.get('/api/quota/:providerId', async (req, res) => {
    try {
      const { providerId } = req.params;
      if (!providerId) return res.status(400).json({ error: 'Provider ID is required' });
      const scope = resolveProviderScope(accounts, providerId, req.query.accountId);
      const { fetchQuotaForProvider } = await getQuotaProviders();
      const result = scope.accountId === 'default'
        ? await fetchQuotaForProvider(providerId)
        : await fetchQuotaForProvider(providerId, scope);
      if (!result.limitReset) return res.json({ ...result, accountId: scope.accountId });

      const limitReset = await limitResetClaims.withClaimStatus(scope.accountId, result.limitReset);
      if (limitReset.status !== 'unconfirmed') {
        void onLimitReset({ account: accounts.resolve(providerId, scope.accountId), limitReset });
      }
      res.json({ ...result, limitReset, accountId: scope.accountId });
    } catch (error) {
      console.error('Failed to fetch quota:', error);
      res.status(error.status || 500).json({ error: error.message || 'Failed to fetch quota' });
    }
  });

  app.get('/api/quota/claude/limit-reset/terminal-command', async (req, res) => {
    try {
      const { accountId } = req.query;
      if (!accountId) return res.status(400).json({ error: 'accountId is required' });
      res.json({ command: await limitResetTerminalCommand(accounts, accountId) });
    } catch (error) {
      console.error('Failed to prepare the limit reset terminal:', error?.message);
      res.status(error.status || 500).json({ error: 'Failed to prepare the limit reset terminal' });
    }
  });

  app.post('/api/quota/claude/limit-reset', async (req, res) => {
    try {
      const { accountId, grantId } = req.body ?? {};
      if (!accountId || !grantId) {
        return res.status(400).json({ error: 'accountId and grantId are required' });
      }
      const scope = resolveProviderScope(accounts, 'claude', accountId);
      const { claimClaudeLimitReset } = await getQuotaProviders();
      res.json(await claimClaudeLimitReset(scope, { grantId, claims: limitResetClaims }));
    } catch (error) {
      console.error('Failed to use the limit reset:', error?.message);
      res.status(error.status || 500).json({ error: 'Failed to use the limit reset' });
    }
  });
}

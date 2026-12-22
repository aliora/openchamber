import { hasInternalCredential } from '../ui-auth/internal-credential.js';
import { maskSecrets } from './secret-mask.js';

const PUBLIC_SCOPES = new Set(['tunnel', 'unknown-public']);

/**
 * Settings › Vega's list of "always approve" rules. Rules are only made on an approval card; here the owner reads and
 * removes them. Closed to Vega's own loopback credential and to a shared tunnel link, like the history route.
 */
export function registerVegaAlwaysApprovalsRoutes(app, { tunnelAuthController, getVegaRuntime }) {
  const withRuntime = (handle) => (req, res) => {
    if (hasInternalCredential(req) || PUBLIC_SCOPES.has(tunnelAuthController?.classifyRequestScope?.(req))) {
      return res.status(403).json({ error: 'Only the owner manages always-approved actions' });
    }
    const runtime = getVegaRuntime();
    if (!runtime) return res.status(503).json({ error: 'Vega is not running' });
    try {
      return handle(runtime, req, res);
    } catch (error) {
      return res.status(500).json({ error: maskSecrets(error?.message ?? String(error)) });
    }
  };

  app.get('/api/vega/always-approvals', withRuntime((runtime, _req, res) => res.json({ rules: runtime.listAlwaysApprovals() })));

  app.delete('/api/vega/always-approvals/:id', withRuntime((runtime, req, res) => {
    runtime.revokeAlwaysApproval(req.params.id);
    // A rule another device already removed is gone either way, so the answer is the list as it is now.
    return res.json({ rules: runtime.listAlwaysApprovals() });
  }));
}

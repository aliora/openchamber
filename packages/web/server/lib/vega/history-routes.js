import { hasInternalCredential } from '../ui-auth/internal-credential.js';
import { maskSecrets } from './secret-mask.js';

const PUBLIC_SCOPES = new Set(['tunnel', 'unknown-public']);

/**
 * "Clear history" for Vega's conversation. `/api` already requires a signed-in session or a paired device; deleting
 * is further closed to Vega's own loopback credential, so nothing Vega says can wipe it, and to a shared tunnel link.
 */
export function registerVegaHistoryRoutes(app, { tunnelAuthController, getVegaRuntime }) {
  const isOwner = (req) => !hasInternalCredential(req) && !PUBLIC_SCOPES.has(tunnelAuthController?.classifyRequestScope?.(req));

  app.delete('/api/vega/history', async (req, res) => {
    if (!isOwner(req)) return res.status(403).json({ error: 'Only the owner clears Vega history' });
    const runtime = getVegaRuntime();
    if (!runtime) return res.status(503).json({ error: 'Vega is not running' });
    try {
      await runtime.clearHistory();
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: maskSecrets(error?.message ?? String(error)) });
    }
  });
}

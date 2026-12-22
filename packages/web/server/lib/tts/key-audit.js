import { hasInternalCredential } from '../ui-auth/internal-credential.js';

const PUBLIC_SCOPES = new Set(['tunnel', 'unknown-public']);

/** Who sent a request that changes a key: Vega itself, a shared tunnel link, a paired device or the owner. */
export async function describeKeyClient(req, res, { tunnelAuthController, uiAuthController } = {}) {
  const ip = req.socket?.remoteAddress ?? 'unknown';
  if (hasInternalCredential(req)) return `client=vega ip=${ip}`;
  const scope = tunnelAuthController?.classifyRequestScope?.(req) ?? 'unknown';
  if (PUBLIC_SCOPES.has(scope)) return `client=tunnel scope=${scope} ip=${ip}`;
  const bearer = /^bearer /i.test(req.headers?.authorization ?? '');
  const context = bearer
    ? await Promise.resolve(uiAuthController?.resolveAuthContext?.(req, res, { allowUrlToken: false })).catch(() => null)
    : null;
  const client = context?.type === 'client' ? `device:${context.clientId ?? 'unknown'}` : 'owner';
  return `client=${client} scope=${scope} ip=${ip}`;
}

/** One line per key set or cleared, so a key that disappears can be traced. Never the key or any part of it. */
export const logKeyChanges = (changes, who, { now = () => new Date(), log = console.log } = {}) => {
  for (const { kind, action } of changes) log(`[keys] ${now().toISOString()} ${action} ${kind} ${who}`);
};

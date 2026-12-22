/**
 * Spends one Claude limit reset, on the user's explicit confirmation only.
 *
 * @module quota/providers/claude/limit-reset
 */

import { randomUUID } from 'node:crypto';

import { authHeaders, isExpired, limitResetUrl, PROFILE_URL, USAGE_URL } from './api.js';
import { findClaudeCredential } from './auth.js';
import { toLimitReset } from './transforms.js';

const READ_TIMEOUT_MS = 15_000;
const CLAIM_TIMEOUT_MS = 25_000;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const REFUSED_RESULTS = new Set(['already_used', 'not_limited', 'cooldown', 'ineligible']);
const REFUSED_REASONS = new Set(['not_next_grant', 'expired', 'paused', 'unknown_grant']);
const REFUSED_STATUSES = new Set([401, 403, 429]);

const refused = (reason) => ({ outcome: 'refused', reason });
const UNCONFIRMED = { outcome: 'unconfirmed' };

const readJson = async (url, credential) => {
  const response = await fetch(url, {
    headers: authHeaders(credential),
    signal: AbortSignal.timeout(READ_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`Anthropic answered ${response.status}`);
  return response.json();
};

/** Anything but a documented answer may hide a spent reset, so it is never read as a refusal. */
const toOutcome = async (response) => {
  if (REFUSED_STATUSES.has(response.status)) return refused('rejected');
  if (!response.ok) return UNCONFIRMED;
  const { result, reason } = (await response.json()) ?? {};
  if (result === 'reset') return { outcome: 'reset' };
  if (REFUSED_RESULTS.has(result)) return refused(result);
  if (result === 'unavailable' && REFUSED_REASONS.has(reason)) return refused(reason);
  return UNCONFIRMED;
};

const send = async ({ credential, organizationId, grantId, requestId }) => {
  try {
    return await toOutcome(await fetch(limitResetUrl(organizationId), {
      method: 'POST',
      headers: { ...authHeaders(credential), 'Content-Type': 'application/json' },
      body: JSON.stringify({ program: 'cedar_ember', grant_id: grantId, request_id: requestId }),
      // A followed redirect would send the request a second time.
      redirect: 'manual',
      signal: AbortSignal.timeout(CLAIM_TIMEOUT_MS)
    }));
  } catch {
    return UNCONFIRMED;
  }
};

const claim = async ({ accountId, configDir }, { grantId, claims, findCredential = findClaudeCredential }) => {
  // One credential for every request: the profile then names the organization this very token belongs to.
  const credential = await findCredential({ configDir });
  if (!credential || isExpired(credential)) return refused('signed_out');

  let organizationId;
  let limitReset;
  try {
    const [profile, usage] = await Promise.all([
      readJson(PROFILE_URL, credential),
      readJson(USAGE_URL, credential)
    ]);
    organizationId = profile?.organization?.uuid;
    limitReset = toLimitReset(usage);
  } catch {
    return refused('unreadable');
  }
  if (!UUID.test(organizationId ?? '')) return refused('unreadable');
  if (limitReset?.grantId !== grantId) return refused('changed');
  if (await claims.isUnresolved({ accountId, organizationId, limitReset })) return UNCONFIRMED;
  if (limitReset.status !== 'ready') return refused(limitReset.status === 'needsLimit' ? 'not_limited' : 'changed');

  const requestId = randomUUID();
  await claims.begin({ accountId, organizationId, limitReset, requestId });
  const result = await send({ credential, organizationId, grantId, requestId });
  if (result.outcome !== 'unconfirmed') {
    await claims.settle(requestId).catch((error) => {
      console.warn('Limit reset record could not be cleared:', error?.message);
    });
  }
  return result;
};

const pendingClaims = new Map();
let queue = Promise.resolve();

/**
 * Sends at most one request, never repeats it, and answers a second call for
 * the same reset with the first one's result. Claims run one after another
 * because two profiles can hold the same Anthropic account.
 *
 * @param {{ accountId: string, configDir?: string }} scope
 * @param {{ grantId: string, claims: object, findCredential?: typeof findClaudeCredential }} request `grantId` is the reset the user confirmed.
 * @returns {Promise<{ outcome: 'reset'|'refused'|'unconfirmed', reason?: string }>}
 */
export const claimLimitReset = (scope, request) => {
  const key = `${scope.accountId}:${request.grantId}`;
  const existing = pendingClaims.get(key);
  if (existing) return existing;

  const pending = queue.then(() => claim(scope, request)).finally(() => pendingClaims.delete(key));
  queue = pending.catch(() => {});
  pendingClaims.set(key, pending);
  return pending;
};

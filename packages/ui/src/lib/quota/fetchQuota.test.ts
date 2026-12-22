import { afterEach, expect, spyOn, test } from 'bun:test';
import { fetchQuota } from './fetchQuota';

const answer = (limitReset: { grantId: string | number }) => spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
  providerId: 'claude', providerName: 'Claude', ok: true, configured: true, usage: { windows: {} }, fetchedAt: 1, limitReset,
}), { headers: { 'content-type': 'application/json' } }));
let network: ReturnType<typeof answer>;
afterEach(() => network.mockRestore());

test('a limit reset passes through, and an unreadable one leaves the usage intact', async () => {
  const limitReset = { grantId: 'reset-1', kind: 'full', status: 'ready', expiresAt: 5, weeklyResetsAt: null };
  network = answer(limitReset);
  expect((await fetchQuota('claude')).limitReset).toEqual(limitReset);
  network.mockRestore();
  network = answer({ grantId: 7 });
  const result = await fetchQuota('claude');
  expect(result.ok).toBe(true);
  expect(result.limitReset).toBeUndefined();
});

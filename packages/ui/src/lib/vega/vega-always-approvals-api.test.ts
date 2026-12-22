import { beforeEach, describe, expect, mock, test } from 'bun:test';

const calls: Array<{ url: string; method: string | undefined }> = [];
let reply = () => new Response('{}', { status: 200 });

mock.module('@/lib/runtime-fetch', () => ({
  runtimeFetch: async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method });
    return reply();
  },
}));

const { fetchVegaAlwaysApprovals, removeVegaAlwaysApproval } = await import('./vega-always-approvals-api');

const rule = { id: 'r 1', kind: 'send_to_session', irreversible: false, example: 'Mesaj: selam', createdAt: 5 };

describe('vega always approvals', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  test('lists the rules', async () => {
    reply = () => new Response(JSON.stringify({ rules: [{ ...rule, platform: 'ios', method: 'faceid' }] }), { status: 200 });
    expect(await fetchVegaAlwaysApprovals()).toEqual([rule]);
    expect(calls).toEqual([{ url: '/api/vega/always-approvals', method: 'GET' }]);
  });

  test('removes one rule and returns the rest', async () => {
    reply = () => new Response(JSON.stringify({ rules: [] }), { status: 200 });
    expect(await removeVegaAlwaysApproval('r 1')).toEqual([]);
    expect(calls).toEqual([{ url: '/api/vega/always-approvals/r%201', method: 'DELETE' }]);
  });

  test("fails with the server's reason, or the status without one", async () => {
    reply = () => new Response(JSON.stringify({ error: 'Vega is off' }), { status: 503 });
    await expect(fetchVegaAlwaysApprovals()).rejects.toThrow('Vega is off');
    reply = () => new Response('nope', { status: 500 });
    await expect(removeVegaAlwaysApproval('x')).rejects.toThrow('HTTP 500');
  });
});

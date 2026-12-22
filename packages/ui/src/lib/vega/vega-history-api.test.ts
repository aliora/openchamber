import { beforeEach, describe, expect, mock, test } from 'bun:test';

const calls: Array<{ url: string; init: RequestInit }> = [];
let reply = () => new Response(JSON.stringify({ ok: true }), { status: 200 });

mock.module('@/lib/runtime-fetch', () => ({
  runtimeFetch: async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return reply();
  },
}));

const { clearVegaHistory } = await import('./vega-history-api');

describe('clearVegaHistory', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  test('deletes the history on the server', async () => {
    reply = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
    await clearVegaHistory();
    expect(calls).toEqual([{ url: '/api/vega/history', init: { method: 'DELETE', headers: { Accept: 'application/json' } } }]);
  });

  test("fails with the server's reason, or the status without one", async () => {
    reply = () => new Response(JSON.stringify({ error: 'Only the owner clears Vega history' }), { status: 403 });
    await expect(clearVegaHistory()).rejects.toThrow('Only the owner clears Vega history');
    reply = () => new Response('nope', { status: 503 });
    await expect(clearVegaHistory()).rejects.toThrow('HTTP 503');
  });
});

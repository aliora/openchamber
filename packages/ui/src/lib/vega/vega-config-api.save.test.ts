import { afterEach, describe, expect, test } from 'bun:test';

import { previewVegaVoice, saveVegaHosts, updateVegaConfig, VegaKeyRejectedError } from './vega-config-api';

const originalFetch = globalThis.fetch;
const CONFIG = { geminiKey: { set: false, last4: null, source: null, envName: 'GEMINI_VERTEX_API_KEY' }, hosts: [], hostsError: null };

const answer = (routes: Record<string, () => Response>) => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input instanceof Request ? input.url : input), 'http://test.local').pathname;
    calls.push(path);
    return routes[path]();
  }) as typeof fetch;
  return calls;
};

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('saving Vega hosts', () => {
  test('reports a failed reconnect apart from the save that went through', async () => {
    const calls = answer({
      '/api/vega/config': () => Response.json(CONFIG),
      '/api/vega/reconnect': () => Response.json({ error: 'broker did not start' }, { status: 500 }),
    });
    expect(await saveVegaHosts([])).toEqual({ config: CONFIG, reconnectError: 'broker did not start' });
    expect(calls).toEqual(['/api/vega/config', '/api/vega/reconnect']);
  });

  test('does not reconnect when the save itself fails', async () => {
    const calls = answer({ '/api/vega/config': () => Response.json({ error: 'unreadable' }, { status: 400 }) });
    await expect(saveVegaHosts([])).rejects.toThrow('unreadable');
    expect(calls).toEqual(['/api/vega/config']);
  });

  test('answers no error when both steps work', async () => {
    answer({ '/api/vega/config': () => Response.json(CONFIG), '/api/vega/reconnect': () => Response.json({ ok: true }) });
    expect((await saveVegaHosts([])).reconnectError).toBeNull();
  });
});

describe('previewing a Vega voice', () => {
  test('answers the sample audio', async () => {
    answer({ '/api/vega/config/voice-preview': () => new Response(new Uint8Array([82, 73, 70, 70]), { headers: { 'Content-Type': 'audio/wav' } }) });
    const sample = await previewVegaVoice('Aoede');
    expect(sample.type).toBe('audio/wav');
    expect(sample.size).toBe(4);
  });

  test('throws the server error instead of playing it', async () => {
    answer({ '/api/vega/config/voice-preview': () => Response.json({ error: 'Gemini refused the key' }, { status: 502 }) });
    await expect(previewVegaVoice('Aoede')).rejects.toThrow('Gemini refused the key');
  });
});

describe('removing the Gemini key', () => {
  test('sends an explicit clear, not an empty key', async () => {
    const bodies: unknown[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json(CONFIG);
    }) as typeof fetch;
    await updateVegaConfig({ clear: ['geminiKey'] });
    expect(bodies).toEqual([{ clear: ['geminiKey'] }]);
  });
});

describe('saving a Gemini key Google refuses', () => {
  test('throws a key-rejected error the forms can name', async () => {
    globalThis.fetch = (async () => Response.json({ error: '(1007) API key not valid', keyRejected: true }, { status: 400 })) as typeof fetch;
    const failure = await updateVegaConfig({ geminiKey: 'bad' }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(VegaKeyRejectedError);
    expect((failure as Error).message).toBe('(1007) API key not valid');
  });

  test('keeps other save failures plain', async () => {
    globalThis.fetch = (async () => Response.json({ error: 'unreadable' }, { status: 400 })) as typeof fetch;
    const failure = await updateVegaConfig({ geminiKey: 'x' }).catch((error: unknown) => error);
    expect(failure instanceof VegaKeyRejectedError).toBe(false);
  });
});

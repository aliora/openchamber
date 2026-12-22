import { afterEach, describe, expect, test } from 'bun:test';

import { updateVoiceApiKeys } from './voiceKeysApi';

const originalFetch = globalThis.fetch;
const STATE = { openai: false, openaiCompatible: true, stt: false, elevenlabs: false, gemini: false };

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const captureBodies = () => {
  const bodies: unknown[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json(STATE);
  }) as typeof fetch;
  return bodies;
};

describe('updating voice keys', () => {
  test('asks the server to clear a removed key by name, never with an empty value', async () => {
    const bodies = captureBodies();
    expect(await updateVoiceApiKeys({ openai: null })).toEqual(STATE);
    await updateVoiceApiKeys({ stt: 'sk-stt' });
    expect(bodies).toEqual([{ clear: ['openai'] }, { stt: 'sk-stt' }]);
  });
});

import { describe, expect, it } from 'vitest';

import { createGeminiTts } from './gemini-tts.js';

const audioResponse = (pcm, mimeType = 'audio/L16;codec=pcm;rate=24000') => ({
  ok: true,
  json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType, data: pcm.toString('base64') } }] } }] }),
});

describe('createGeminiTts', () => {
  it('asks Vertex for audio in the chosen voice and returns the PCM', async () => {
    const calls = [];
    const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
    const tts = createGeminiTts({
      apiKey: 'test-key',
      fetchImpl: async (url, init) => {
        calls.push({ url, body: JSON.parse(init.body) });
        return audioResponse(pcm);
      },
    });
    expect(await tts('Merhaba.')).toEqual(pcm);
    expect(calls[0].url).toBe('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.8-flash-tts:generateContent?key=test-key');
    expect(calls[0].body.contents[0].parts[0].text).toBe('Merhaba.');
    expect(calls[0].body.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(calls[0].body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Sulafat');
  });

  it('plays only the data chunk of a WAV answer, not its header or the C2PA chunk after it', async () => {
    const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
    const chunk = (id, body) => Buffer.concat([Buffer.from(id, 'ascii'), Buffer.from(new Uint32Array([body.length]).buffer), body]);
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(1, 0);
    fmt.writeUInt16LE(1, 2);
    fmt.writeUInt32LE(24000, 4);
    const body = Buffer.concat([Buffer.from('WAVE', 'ascii'), chunk('fmt ', fmt), chunk('data', pcm), chunk('C2PA', Buffer.from('jumbjumdc2pa'))]);
    const wav = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from(new Uint32Array([body.length]).buffer), body]);
    const tts = createGeminiTts({ apiKey: 'k', fetchImpl: async () => audioResponse(wav, 'audio/wav') });
    expect(await tts('Merhaba.')).toEqual(pcm);
  });

  it('resamples audio that is not 24 kHz', async () => {
    const pcm = Buffer.alloc(16000 * 2);
    const tts = createGeminiTts({ apiKey: 'k', fetchImpl: async () => audioResponse(pcm, 'audio/L16;rate=16000') });
    const out = await tts('Bir.');
    expect(Math.abs(out.length - 24000 * 2)).toBeLessThan(8);
  });

  it.each([429, 403, 500])('throws on HTTP %i without the key in the message', async (status) => {
    const tts = createGeminiTts({ apiKey: 'secret-key', fetchImpl: async () => ({ ok: false, status }) });
    const error = await tts('Bir.').catch((caught) => caught);
    expect(error.message).toBe(`Gemini TTS HTTP ${status}`);
    expect(error.message).not.toContain('secret-key');
  });

  it('throws when the answer has no audio', async () => {
    const tts = createGeminiTts({ apiKey: 'k', fetchImpl: async () => ({ ok: true, json: async () => ({ candidates: [] }) }) });
    await expect(tts('Bir.')).rejects.toThrow('no audio');
  });
});

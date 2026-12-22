import { describe, expect, it, vi } from 'vitest';

import { createSpeechOut } from './speech-out.js';
import { ACK_LINES } from './spoken-reply.js';

const pcmOf = (source, text) => Buffer.from(`${source}:${text}`);

describe('createSpeechOut', () => {
  it('caches the warmed lines and only those', async () => {
    const primary = vi.fn(async (text) => pcmOf('gemini', text));
    const speechOut = createSpeechOut({ primary, fallback: vi.fn() });
    await speechOut.warm(ACK_LINES);
    expect(primary).toHaveBeenCalledTimes(4);
    expect(await speechOut.synthesize(ACK_LINES[0])).toEqual(pcmOf('gemini', ACK_LINES[0]));
    expect(primary).toHaveBeenCalledTimes(4);
    await speechOut.synthesize('Bir cevap.');
    await speechOut.synthesize('Bir cevap.');
    expect(primary).toHaveBeenCalledTimes(6);
  });

  it('falls back to the local voice, says so once, and retries Gemini after a minute', async () => {
    let clock = 0;
    const primary = vi.fn(async () => {
      throw new Error('Gemini TTS HTTP 429');
    });
    const fallback = vi.fn(async (text) => pcmOf('local', text));
    const onFallback = vi.fn();
    const speechOut = createSpeechOut({ primary, fallback, onFallback, now: () => clock });
    expect(await speechOut.synthesize('Bir.')).toEqual(pcmOf('local', 'Bir.'));
    expect(await speechOut.synthesize('İki.')).toEqual(pcmOf('local', 'İki.'));
    expect(primary).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(onFallback).toHaveBeenCalledWith('Gemini TTS HTTP 429');
    clock = 60 * 1000;
    primary.mockResolvedValueOnce(pcmOf('gemini', 'Üç.'));
    expect(await speechOut.synthesize('Üç.')).toEqual(pcmOf('gemini', 'Üç.'));
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('speaks everything locally without Gemini and does not warm', async () => {
    const fallback = vi.fn(async (text) => pcmOf('local', text));
    const onFallback = vi.fn();
    const speechOut = createSpeechOut({ primary: null, fallback, onFallback });
    await speechOut.warm(ACK_LINES);
    expect(fallback).not.toHaveBeenCalled();
    expect(await speechOut.synthesize('Bir.')).toEqual(pcmOf('local', 'Bir.'));
    expect(onFallback).toHaveBeenCalledTimes(1);
  });
});

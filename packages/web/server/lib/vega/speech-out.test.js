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

  it('asks Gemini again during the pause when the local voice cannot speak', async () => {
    const primary = vi.fn(async (text) => pcmOf('gemini', text));
    primary.mockRejectedValueOnce(new Error('Gemini TTS HTTP 500'));
    const fallback = vi.fn(async () => {
      throw new Error('TTS model is downloading');
    });
    const onFallback = vi.fn();
    const speechOut = createSpeechOut({ primary, fallback, onFallback });
    expect(await speechOut.synthesize('Bir.')).toEqual(pcmOf('gemini', 'Bir.'));
    expect(await speechOut.synthesize('İki.')).toEqual(pcmOf('gemini', 'İki.'));
    expect(onFallback).not.toHaveBeenCalled();
  });

  it('reads the whole sentence when the stream fails before its first sound and the local voice cannot speak', async () => {
    const primaryStream = vi.fn(() => {
      throw new Error('Gemini TTS HTTP 500');
    });
    const fallback = vi.fn(async () => {
      throw new Error('TTS model is downloading');
    });
    const speechOut = createSpeechOut({ primary: async (text) => pcmOf('gemini', text), primaryStream, fallback });
    const pieces = [];
    for await (const piece of speechOut.speak('Bir.')) pieces.push(piece);
    expect(pieces).toEqual([pcmOf('gemini', 'Bir.')]);
  });

  it('keeps the warmed lines of the local voice for when Gemini cannot speak, and warms them in the voice of Gemini later', async () => {
    let clock = 0;
    const primary = vi.fn(async () => {
      throw new Error('no Gemini key');
    });
    const fallback = vi.fn(async (text) => pcmOf('local', text));
    const speechOut = createSpeechOut({ primary, fallback, now: () => clock });
    await speechOut.warm(ACK_LINES);
    expect(fallback).toHaveBeenCalledTimes(4);
    clock = 60 * 1000;
    expect(await speechOut.synthesize(ACK_LINES[0])).toEqual(pcmOf('local', ACK_LINES[0]));
    expect(fallback).toHaveBeenCalledTimes(4);
    clock = 120 * 1000;
    primary.mockImplementation(async (text) => pcmOf('gemini', text));
    await speechOut.warm(ACK_LINES);
    expect(await speechOut.synthesize(ACK_LINES[0])).toEqual(pcmOf('gemini', ACK_LINES[0]));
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

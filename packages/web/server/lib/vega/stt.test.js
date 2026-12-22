import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { createGeminiStt, createLocalStt, googleTimeoutFor, createVegaTranscriber, DEFAULT_STT_HINTS, openVegaTranscriber, spokenWords, TEXT_MODE_LINE } from './stt.js';

const okResponse = (text) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
const pcm = Buffer.alloc(3200);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const heard = (transcriber) =>
  new Promise((resolve) => {
    transcriber.once('transcript', ({ transcript }) => resolve(transcript));
    transcriber.appendPcm16(pcm);
    transcriber.commit();
  });

describe('createGeminiStt', () => {
  it('sends the utterance as inline WAV with the name hints', async () => {
    const fetchImpl = vi.fn(async () => okResponse(' Vega, Gate testlerini anlat. '));
    const stt = createGeminiStt({ apiKey: 'k-1', model: 'gemini-3.5-flash', hints: ['Gate', 'Vega', 'Gate'], fetchImpl });
    expect(await stt.transcribe(pcm)).toBe('Vega, Gate testlerini anlat.');
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash:generateContent?key=k-1');
    const body = JSON.parse(init.body);
    const [audio, prompt] = body.contents[0].parts;
    expect(audio.inlineData.mimeType).toBe('audio/wav');
    expect(Buffer.from(audio.inlineData.data, 'base64').length).toBe(44 + pcm.length);
    expect(prompt.text).toMatch(/özel isimler.*: Gate, Vega\.$/);
  });

  it.each(['MSI', 'Vega.', 'Evet', 'Onayla'])('listens again before it believes a lone %s, which a noise can also produce', async (text) => {
    const answering = (check) => vi.fn().mockResolvedValueOnce(okResponse(text)).mockResolvedValueOnce(okResponse(check));
    const noise = answering('[KONUŞMA YOK]');
    expect(await createGeminiStt({ apiKey: 'k', model: 'gemini-3.5-flash', fetchImpl: noise }).transcribe(pcm)).toBe('');
    expect(JSON.parse(noise.mock.calls[1][1].body).contents[0].parts[1].text).not.toContain('Vega');
    expect(await createGeminiStt({ apiKey: 'k', model: 'gemini-3.5-flash', fetchImpl: answering('evet') }).transcribe(pcm)).toBe(text);
  });

  it('asks only once for any other sentence', async () => {
    const fetchImpl = vi.fn(async () => okResponse('Tamam, MSI loglarına bak'));
    expect(await createGeminiStt({ apiKey: 'k', model: 'gemini-3.5-flash', fetchImpl }).transcribe(pcm)).toBe('Tamam, MSI loglarına bak');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('waits longer on Google for a long sentence than for a short one', () => {
    const seconds = (sec) => sec * 32000;
    expect(googleTimeoutFor(seconds(1))).toBe(1500);
    expect(googleTimeoutFor(seconds(4))).toBe(1500);
    expect(googleTimeoutFor(seconds(13.5))).toBe(2925);
  });

  it('uses the AI Studio host for an AI Studio key', async () => {
    const fetchImpl = vi.fn(async () => okResponse('x'));
    await createGeminiStt({ apiKey: 'k', model: 'gemini-3.8-flash', endpoint: 'aistudio', fetchImpl }).transcribe(pcm);
    expect(fetchImpl.mock.calls[0][0]).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.8-flash:generateContent\?key=k$/);
  });

  it('fails on an HTTP error without the key in the message', async () => {
    const stt = createGeminiStt({ apiKey: 'secret-key', model: 'gemini-3.5-flash', fetchImpl: async () => ({ ok: false, status: 429 }) });
    await expect(stt.transcribe(pcm)).rejects.toThrow('Gemini STT HTTP 429');
    await expect(stt.transcribe(pcm)).rejects.not.toThrow(/secret-key/);
  });

  it('carries the default hint list', () => {
    expect(DEFAULT_STT_HINTS).toEqual(['Vega', 'Gate', 'Zone', 'Lens', 'OpenChamber', 'Opus', 'Sonnet', 'Haiku', 'Gemini', 'Pi5', 'MSI', 'Visiosoft']);
  });
});

describe('spokenWords', () => {
  it.each(['(Gerilim)', '[Gerilim müziği]', '[...müzik çalıyor...]', '[MÜZİK ÇALIY', '*öksürük*', '00:00', '00:00:00', '...', 'İzlediğiniz için teşekkür ederim.', 'Altyazı M.K.', 'Bu videonun', '[KONUŞMA YOK]'])('hears nobody in %s', (transcript) => {
    expect(spokenWords(transcript)).toBe('');
  });

  it.each(['Evet.', 'dur', 'Hayır', 'MSI', 'saat 10:30', 'İzlediğiniz için teşekkürler yazısını kaldır'])('keeps %s', (transcript) => {
    expect(spokenWords(transcript)).toBe(transcript);
  });

  it('keeps the words said next to a sound label', () => {
    expect(spokenWords('[müzik] evet, (öksürük) başla')).toBe('evet, başla');
  });
});

describe('createVegaTranscriber', () => {
  it('passes on no made-up words from either engine, finished or partial', async () => {
    const labels = { transcribe: async () => '(Gerilim müziği)' };
    const primaryOnly = createVegaTranscriber({ primary: labels, fallback: null });
    expect(await heard(primaryOnly)).toBe('');
    expect(await primaryOnly.partial(pcm)).toBe('');
    const down = { transcribe: async () => Promise.reject(new Error('timed out')) };
    expect(await heard(createVegaTranscriber({ primary: down, fallback: labels, logger: { warn: vi.fn() } }))).toBe('');
  });

  it('hears through the primary engine', async () => {
    const transcriber = createVegaTranscriber({ primary: { transcribe: async () => 'merhaba' }, fallback: { transcribe: async () => 'yedek' } });
    expect(await heard(transcriber)).toBe('merhaba');
  });

  it('falls back when the primary fails', async () => {
    const logger = { warn: vi.fn() };
    const transcriber = createVegaTranscriber({ primary: { transcribe: async () => Promise.reject(new Error('HTTP 429')) }, fallback: { transcribe: async () => 'yedek' }, logger });
    expect(await heard(transcriber)).toBe('yedek');
  });

  it('says once that typing still works when nothing can hear', async () => {
    const logger = { warn: vi.fn() };
    const transcriber = createVegaTranscriber({ primary: { transcribe: async () => Promise.reject(new Error('down')) }, fallback: null, logger });
    const lines = [];
    transcriber.on('unavailable', ({ line }) => lines.push(line));
    expect(await heard(transcriber)).toBe('');
    expect(await heard(transcriber)).toBe('');
    expect(lines).toEqual([TEXT_MODE_LINE]);
  });

  it('answers in the order the sentences were said, though the backup hears the first one last', async () => {
    let backupHeard;
    const primary = { transcribe: vi.fn().mockRejectedValueOnce(new Error('timed out')).mockResolvedValueOnce('ikinci') };
    const fallback = { transcribe: () => new Promise((resolve) => (backupHeard = resolve)) };
    const transcriber = createVegaTranscriber({ primary, fallback, logger: { warn: vi.fn() } });
    const answers = [];
    transcriber.on('transcript', ({ transcript }) => answers.push(transcript));
    transcriber.commit();
    transcriber.commit();
    await flush();
    expect(answers).toEqual([]);
    backupHeard('birinci');
    await flush();
    expect(answers).toEqual(['birinci', 'ikinci']);
  });

  it('hears an unfinished sentence through the engine that last worked, and stays silent when that fails', async () => {
    const primary = { transcribe: vi.fn(async () => Promise.reject(new Error('HTTP 429'))) };
    const fallback = { transcribe: vi.fn(async () => 'yedek') };
    const transcriber = createVegaTranscriber({ primary, fallback, logger: { warn: vi.fn() } });
    expect(await transcriber.partial(pcm)).toBe('');
    await heard(transcriber);
    expect(await transcriber.partial(pcm)).toBe('yedek');
    expect(primary.transcribe).toHaveBeenCalledTimes(2);
  });
});

describe('createLocalStt', () => {
  const dictation = ({ installed }) => {
    const session = Object.assign(new EventEmitter(), {
      appendPcm16: vi.fn(),
      commit: () => queueMicrotask(() => session.emit('transcript', { transcript: ' yerel ' })),
      close: vi.fn(),
    });
    return {
      session,
      getStatus: vi.fn(async () => ({ models: [{ id: 'whisper-base-int8', installed }] })),
      createSttSession: vi.fn(async () => ({ session })),
    };
  };

  it('transcribes with an installed model', async () => {
    const service = dictation({ installed: true });
    expect(await createLocalStt(service, 'whisper-base').transcribe(pcm)).toBe('yerel');
    expect(service.createSttSession).toHaveBeenCalledWith({ provider: 'local', language: 'tr', localModel: 'whisper-base-int8' });
  });

  it('answers overlapping requests one at a time, each with its own words', async () => {
    const service = dictation({ installed: true });
    let commits = 0;
    service.session.commit = () => {
      const transcript = `cümle ${(commits += 1)}`;
      setTimeout(() => service.session.emit('transcript', { transcript }), 5);
    };
    const stt = createLocalStt(service, 'whisper-base');
    expect(await Promise.all([stt.transcribe(pcm), stt.transcribe(pcm)])).toEqual(['cümle 1', 'cümle 2']);
  });

  it('does not start a download for a missing model', async () => {
    const service = dictation({ installed: false });
    await expect(createLocalStt(service, 'whisper-base').transcribe(pcm)).rejects.toThrow('whisper-base is not installed');
    expect(service.createSttSession).not.toHaveBeenCalled();
  });
});

describe('openVegaTranscriber', () => {
  const settings = { sttPrimary: 'gemini-3.5-flash', sttFallback: 'text', sttHints: ['Gate'] };

  it('drops to text mode without a key and no backup', async () => {
    const transcriber = openVegaTranscriber({ settings, apiKey: null, logger: { warn: vi.fn() } });
    const lines = [];
    transcriber.on('unavailable', ({ line }) => lines.push(line));
    expect(await heard(transcriber)).toBe('');
    await flush();
    expect(lines).toEqual([TEXT_MODE_LINE]);
  });

  it('passes the hint list to Google', async () => {
    const fetchImpl = vi.fn(async () => okResponse('Gate'));
    const transcriber = openVegaTranscriber({ settings, apiKey: 'k', fetchImpl, logger: { warn: vi.fn() } });
    expect(await heard(transcriber)).toBe('Gate');
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).contents[0].parts[1].text).toMatch(/: Gate\.$/);
  });
});

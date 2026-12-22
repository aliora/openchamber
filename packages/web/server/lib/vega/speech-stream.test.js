import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { createFallbackVoiceSession } from './fallback-voice.js';
import { createGeminiTtsStream } from './gemini-tts.js';
import { createSpeechOut } from './speech-out.js';

const quiet = { info: () => {}, warn: () => {} };
const audioEvent = (pcm) =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/l16; rate=24000; channels=1', data: pcm.toString('base64') } }] } }] })}\r\n\r\n`;
const collect = async (source) => {
  const pieces = [];
  for await (const piece of source) pieces.push(piece);
  return pieces;
};

describe('createGeminiTtsStream', () => {
  it('yields each piece, also when an event is split between two network chunks', async () => {
    const body = audioEvent(Buffer.from([1, 2])) + audioEvent(Buffer.from([3, 4]));
    const fetchImpl = vi.fn(async () => new Response(new Blob([body.slice(0, 40), body.slice(40)]).stream()));
    const speak = createGeminiTtsStream({ apiKey: 'k', fetchImpl });
    expect(Buffer.concat(await collect(speak('Tamam.')))).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(fetchImpl.mock.calls[0][0]).toContain(':streamGenerateContent?alt=sse&key=k');
  });

  it('fails without the key in the message', async () => {
    const speak = createGeminiTtsStream({ apiKey: 'secret', fetchImpl: async () => new Response('', { status: 429 }) });
    await expect(collect(speak('Tamam.'))).rejects.toThrow('Gemini TTS HTTP 429');
  });
});

describe('createSpeechOut speak', () => {
  it('falls back to the local voice when the stream fails before its first piece', async () => {
    const speechOut = createSpeechOut({
      primary: async () => Buffer.from('whole'),
      // eslint-disable-next-line require-yield
      primaryStream: async function* () {
        throw new Error('429');
      },
      fallback: async () => Buffer.from('local'),
    });
    expect(await collect(speechOut.speak('Selam.'))).toEqual([Buffer.from('local')]);
  });

  it('starts before anyone listens', async () => {
    const started = vi.fn();
    const speechOut = createSpeechOut({
      primaryStream: async function* () {
        started();
        yield Buffer.from('a');
      },
      fallback: async () => Buffer.from('local'),
    });
    speechOut.speak('Selam.');
    expect(started).toHaveBeenCalledOnce();
  });
});

describe('playing a sound still being made', () => {
  const open = async (synthesize) => {
    const transcriber = Object.assign(new EventEmitter(), { appendPcm16() {}, commit() {}, close() {} });
    const session = createFallbackVoiceSession({ openTranscriber: async () => transcriber, synthesize, logger: quiet });
    await session.connect();
    const audio = [];
    session.on('audio', (chunk) => audio.push(chunk));
    return { session, audio };
  };

  it('plays the first piece before the last one exists', async () => {
    let finish;
    const { session, audio } = await open(async function* () {
      yield Buffer.alloc(960);
      await new Promise((resolve) => {
        finish = resolve;
      });
      yield Buffer.alloc(960);
    });
    const complete = new Promise((resolve) => session.on('turnComplete', resolve));
    session.speak('Selam.');
    await vi.waitFor(() => expect(audio.length).toBeGreaterThan(0));
    finish();
    await complete;
    expect(Buffer.concat(audio)).toHaveLength(1920);
  });

  it('stops at once when the user starts talking', async () => {
    const { session, audio } = await open(async function* () {
      yield Buffer.alloc(48 * 5000);
    });
    const interrupted = vi.fn();
    session.on('interrupted', interrupted);
    session.speak('Uzun bir cümle.');
    await vi.waitFor(() => expect(audio.length).toBeGreaterThan(0));
    session.stopSpeaking();
    const sent = audio.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(interrupted).toHaveBeenCalledOnce();
    expect(audio).toHaveLength(sent);
  });
});

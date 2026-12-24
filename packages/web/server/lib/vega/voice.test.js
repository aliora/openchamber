import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { heardBytes, startFakeVoiceServices } from './fake-voice-services.js';
import { createPhoneHearing } from './phone-hearing.js';
import { ACK_LINES } from './spoken-reply.js';
import { TEXT_MODE_LINE } from './stt.js';
import { createVegaVoice } from './voice.js';

const QUOTA = { status: 401, body: '{"detail":{"status":"quota_exceeded"}}' };
const LOCAL_SOUND = Buffer.alloc(960, 3);
const GOOGLE_SOUND = Buffer.alloc(960, 2);

const loud = () => {
  const pcm = Buffer.alloc(3200);
  for (let offset = 0; offset < pcm.length; offset += 2) pcm.writeInt16LE((offset / 2) % 20 < 10 ? 9000 : -9000, offset);
  return pcm;
};
const quiet = () => Buffer.alloc(3200);

const googleSpeech = (requests) => async (url, { body }) => {
  requests.push(JSON.parse(body).contents[0].parts[0].text);
  const event = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/l16; rate=24000', data: GOOGLE_SOUND.toString('base64') } }] } }] };
  return new Response(`data: ${JSON.stringify(event)}\r\n\r\n`);
};

/** The installed local model, which hears the same words every time. */
const localWhisper = (transcript) => ({
  getStatus: async () => ({ models: [{ id: 'whisper-base-int8', installed: true }] }),
  createSttSession: async () => {
    const session = Object.assign(new EventEmitter(), { appendPcm16() {}, commit: () => queueMicrotask(() => session.emit('transcript', { transcript })), close() {} });
    return { session };
  },
});

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const setup = async ({ behaviour = {}, settings = {}, elevenKey = 'eleven-secret', googleKey = 'google-secret', local = null, fetchImpl, speakLocally = async () => LOCAL_SOUND } = {}) => {
  const fake = await startFakeVoiceServices(behaviour);
  const env = { fake, googleLines: [], changes: 0, elevenKey, googleKey, warnings: [] };
  env.settings = { geminiEndpoint: 'vertex', vertexProject: 'p', sttPrimary: 'gemini-3.5-flash', sttFallback: local ? 'whisper-base' : 'text', elevenVoice: 'voiceOne1', ...settings };
  env.voice = createVegaVoice({
    settings: () => env.settings,
    elevenLabsKey: () => env.elevenKey,
    googleKey: () => env.googleKey,
    names: () => ['Orman Feneri'],
    dictationService: local ?? undefined,
    speakLocally,
    elevenLabsUrl: fake.url,
    googleUrl: fake.googleUrl,
    onChange: () => (env.changes += 1),
    fetchImpl: fetchImpl ?? (async (url, init) => (String(url).startsWith(fake.url) ? fetch(url, init) : googleSpeech(env.googleLines)(url, init))),
    logger: { info() {}, warn: (...parts) => env.warnings.push(parts.join(' ')) },
  });
  cleanups.push(async () => {
    env.voice.close();
    await fake.close();
  });
  env.call = async () => {
    const session = env.voice.createSession();
    const call = { session, words: [], partials: [], lines: [] };
    session.on('inputTranscript', (event) => call.words.push(event.text));
    session.on('inputPartial', (event) => call.partials.push(event.text));
    session.on('outputTranscript', ({ text }) => call.lines.push(text));
    await session.connect();
    cleanups.push(() => session.close());
    call.say = async ({ pace = 0 } = {}) => {
      const before = call.words.length;
      for (let i = 0; i < 6; i += 1) {
        session.sendAudio(loud());
        if (pace) await new Promise((resolve) => setTimeout(resolve, pace));
      }
      for (let i = 0; i < 8; i += 1) session.sendAudio(quiet());
      const endedAt = Date.now();
      await vi.waitFor(() => expect(call.words.length).toBe(before + 1), { timeout: 4000 });
      return { text: call.words.at(-1), waited: Date.now() - endedAt };
    };
    return call;
  };
  env.speak = async (text) => {
    const sound = env.voice.speechOut.speak(text);
    if (Buffer.isBuffer(sound)) return sound;
    const pieces = [];
    for await (const piece of sound) pieces.push(piece);
    return Buffer.concat(pieces);
  };
  return env;
};

describe('hearing through the stages', () => {
  it('hears with ElevenLabs over one connection a sentence, from its first sound on', async () => {
    const env = await setup({ behaviour: { scribe: { text: 'Merhaba Vega.', partial: 'Merhaba' } } });
    const call = await env.call();
    call.session.sendAudio(quiet());
    expect((await call.say()).text).toBe('Merhaba Vega.');
    expect((await call.say()).text).toBe('Merhaba Vega.');
    expect(env.fake.seen.scribe).toHaveLength(2);
    expect(env.fake.seen.google).toHaveLength(0);
    const [first] = env.fake.seen.scribe;
    expect(first.query.get('model_id')).toBe('scribe_v3_live');
    expect(first.query.getAll('keyterms')).toEqual(['Orman Feneri']);
    expect(heardBytes(first)).toBeGreaterThanOrEqual(6 * 3200);
    await vi.waitFor(() => expect(env.fake.seen.scribe.every(({ closed }) => closed)).toBe(true));
    expect(env.voice.status().hearing).toEqual({ stage: 'elevenlabs', note: null });
  });

  it('1→2: a refusal hands the same sentence to Google and the next ones start there', async () => {
    const env = await setup({ behaviour: { scribe: { refuse: QUOTA }, google: { text: 'Merhaba Vega.' } } });
    const call = await env.call();
    const { text, waited } = await call.say();
    expect(text).toBe('Merhaba Vega.');
    expect(waited).toBeLessThan(1500);
    expect(heardBytes(env.fake.seen.google[0])).toBeGreaterThanOrEqual(6 * 3200);
    await call.say();
    expect(env.fake.seen.scribe).toHaveLength(1);
    expect(env.voice.status()).toEqual({
      hearing: { stage: 'google', note: 'Duyma: Google (ElevenLabs kotası bitti)' },
      speech: { stage: 'elevenlabs', note: null },
    });
    expect(env.changes).toBe(1);
    expect(env.warnings.join()).not.toContain('secret');
  });

  it('1→2 in the middle of a sentence: Google gets it from its beginning and only then', async () => {
    const env = await setup({ behaviour: { scribe: { text: 'yarım', dropAfter: 4 }, google: { text: 'Bütün cümle.' } } });
    const call = await env.call();
    expect((await call.say({ pace: 20 })).text).toBe('Bütün cümle.');
    expect(env.fake.seen.scribe[0].committed).toBe(false);
    expect(heardBytes(env.fake.seen.google[0])).toBeGreaterThanOrEqual(6 * 3200);
    expect(call.words).toEqual(['Bütün cümle.']);
  });

  it('no final words in time: the sentence still comes, in about a second and a half', async () => {
    const env = await setup({ behaviour: { scribe: { text: 'x', noAnswer: true }, google: { text: 'Yine duydum.' } } });
    const call = await env.call();
    const { text, waited } = await call.say();
    expect(text).toBe('Yine duydum.');
    expect(waited).toBeLessThan(2000);
  });

  it('takes what Google heard before the audio ended', async () => {
    const env = await setup({ elevenKey: null, behaviour: { google: { text: 'Erken bitti.', early: true } } });
    const call = await env.call();
    expect((await call.say()).text).toBe('Erken bitti.');
  });

  it('2→3 and 3→1: the local model, the soonest to answer, finishes the sentence while both are away, and ElevenLabs is back after its pause', async () => {
    let ahead = 0;
    const realNow = Date.now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
    cleanups.push(() => clock.mockRestore());
    const env = await setup({ behaviour: { scribe: { refuse: { status: 503, body: '' } }, google: { refuse: { status: 503, body: '' } } }, local: localWhisper('Yerel duydu.') });
    const call = await env.call();
    expect((await call.say()).text).toBe('Yerel duydu.');
    expect(env.fake.seen.google).toHaveLength(0);
    env.fake.behaviour.scribe = { text: 'Geri geldim.' };
    expect((await call.say()).text).toBe('Yerel duydu.');
    expect(env.fake.seen.google).toHaveLength(1);
    expect(env.voice.status().hearing).toEqual({ stage: 'local', note: 'Duyma: yerel tanıma (ElevenLabs cevap vermiyor, Google cevap vermiyor)' });
    ahead = 16_000;
    expect((await call.say()).text).toBe('Geri geldim.');
    expect(env.voice.status().hearing.note).toBeNull();
  });

  it('says once that it cannot hear when nothing is left', async () => {
    const env = await setup({ elevenKey: null, googleKey: null });
    const call = await env.call();
    for (let sentence = 0; sentence < 2; sentence += 1) {
      for (let i = 0; i < 6; i += 1) call.session.sendAudio(loud());
      for (let i = 0; i < 8; i += 1) call.session.sendAudio(quiet());
      await vi.waitFor(() => expect(call.lines).toEqual([TEXT_MODE_LINE]));
    }
    expect(call.words).toEqual([]);
  });

  it('hears the finished sentence with Google when Vertex has no project', async () => {
    const env = await setup({ elevenKey: null, settings: { vertexProject: '' }, fetchImpl: async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Toplu duydum.' }] } }] })) });
    const call = await env.call();
    expect((await call.say()).text).toBe('Toplu duydum.');
    expect(env.fake.seen.google).toHaveLength(0);
  });

  it('sends nothing during silence and lets go of a dropped sentence', async () => {
    const env = await setup({ behaviour: { scribe: { text: 'x' } } });
    const call = await env.call();
    for (let i = 0; i < 20; i += 1) call.session.sendAudio(quiet());
    expect(env.fake.seen.scribe).toHaveLength(0);
    for (let i = 0; i < 4; i += 1) call.session.sendAudio(loud());
    await vi.waitFor(() => expect(env.fake.seen.scribe).toHaveLength(1));
    call.session.discardInput();
    await vi.waitFor(() => expect(env.fake.seen.open).toBe(1)); // the open speech line
    expect(env.fake.seen.scribe[0].committed).toBe(false);
  });
});

describe('speaking through the stages', () => {
  it('speaks every line over the same ElevenLabs line, in the chosen voice', async () => {
    const env = await setup();
    expect((await env.speak('Bir.')).length).toBe(4800);
    await env.speak('İki.');
    expect(env.fake.seen.dialogue).toHaveLength(1);
    expect(env.fake.seen.dialogue[0]).toMatchObject({ lines: ['Bir.', 'İki.'], voices: ['voiceOne1'], key: 'eleven-secret' });
  });

  it('1→2: no credit left, Google speaks this line and the next; hearing stays with ElevenLabs', async () => {
    const env = await setup({ behaviour: { dialogue: { refuse: QUOTA } } });
    expect(await env.speak('Bir.')).toEqual(GOOGLE_SOUND);
    expect(await env.speak('İki.')).toEqual(GOOGLE_SOUND);
    expect(env.googleLines).toEqual(['Bir.', 'İki.']);
    expect(env.fake.seen.dialogue).toHaveLength(1);
    expect(env.voice.status()).toEqual({
      hearing: { stage: 'elevenlabs', note: null },
      speech: { stage: 'google', note: 'Konuşma: Google (ElevenLabs kotası bitti)' },
    });
  });

  it('Google speaks in the Google voice from the settings', async () => {
    const voices = [];
    const env = await setup({
      elevenKey: null,
      settings: { voice: 'Kore' },
      fetchImpl: (url, init) => {
        voices.push(JSON.parse(init.body).generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName);
        return googleSpeech([])(url, init);
      },
    });
    await env.speak('Merhaba.');
    expect(voices).toEqual(['Kore']);
  });

  it('2→3 with a paid voice: the local voice speaks and the note says why; another voice is asked at once', async () => {
    const env = await setup({ googleKey: null, behaviour: { dialogue: { paid: true } } });
    expect(await env.speak('Bir.')).toEqual(LOCAL_SOUND);
    expect(env.voice.status().speech.note).toBe('Konuşma: yerel ses (ElevenLabs bu ses için ücretli plan istiyor, Google anahtarı yok)');
    env.fake.behaviour.dialogue = {};
    env.settings = { ...env.settings, elevenVoice: 'voiceTwo2' };
    expect((await env.speak('İki.')).length).toBe(4800);
    expect(env.fake.seen.dialogue.at(-1).voices).toEqual(['voiceTwo2']);
    expect(env.voice.status().speech.note).toBeNull();
  });

  it('hands over in about a second when ElevenLabs stays silent, together with the lines behind it', async () => {
    const env = await setup({ behaviour: { dialogue: { mute: true } } });
    const startedAt = Date.now();
    expect(await Promise.all([env.speak('Bir.'), env.speak('İki.')])).toEqual([GOOGLE_SOUND, GOOGLE_SOUND]);
    expect(Date.now() - startedAt).toBeLessThan(1500);
  });

  it('has the acknowledgements ready in the local voice', async () => {
    const speakLocally = vi.fn(async () => LOCAL_SOUND);
    const env = await setup({ elevenKey: null, googleKey: null, speakLocally });
    await env.voice.speechOut.warm(ACK_LINES);
    expect(speakLocally).toHaveBeenCalledTimes(ACK_LINES.length);
    expect(ACK_LINES.map((line) => env.voice.speechOut.speak(line))).toEqual(ACK_LINES.map(() => LOCAL_SOUND));
    expect(speakLocally).toHaveBeenCalledTimes(ACK_LINES.length);
  });

  it('does not start a half-read line again in another voice', async () => {
    const env = await setup({ behaviour: { dialogue: { dropAfterSound: true } } });
    expect((await env.speak('Bir.')).length).toBe(4800);
    expect(env.googleLines).toEqual([]);
    expect(env.voice.status().speech.stage).toBe('google');
  });

  it('stops the making when the user talks over it, and a new line is ready', async () => {
    const env = await setup({ behaviour: { dialogue: { slow: true } } });
    const call = await env.call();
    call.session.speak('Uzun bir cevap.');
    await vi.waitFor(() => expect(env.fake.seen.dialogue[0].lines).toHaveLength(1));
    call.session.stopSpeaking();
    await vi.waitFor(() => expect(env.fake.seen.dialogue[0].closed).toBe(true));
    await vi.waitFor(() => expect(env.fake.seen.dialogue).toHaveLength(2));
    expect(env.googleLines).toEqual([]);
    expect(env.voice.status().speech.note).toBeNull();
  });
});

describe('the fallback engine, for private topics', () => {
  it('keeps the sound and the answer on this machine, for a phone as well', async () => {
    const env = await setup({ settings: { voiceEngine: 'fallback' }, local: localWhisper('Yerelde duydum.') });
    const call = await env.call();
    expect((await call.say()).text).toBe('Yerelde duydum.');
    expect(await env.speak('Merhaba.')).toEqual(LOCAL_SOUND);
    await expect(env.voice.phone.ticket()).rejects.toMatchObject({ account: true });
    expect(() => env.voice.phone.openGoogle({})).toThrow();
    expect(env.fake.seen.scribe).toHaveLength(0);
    expect(env.fake.seen.google).toHaveLength(0);
    expect(env.googleLines).toEqual([]);
    expect(env.voice.status()).toEqual({ hearing: null, speech: { stage: 'local', note: null } });
  });
});

describe('a sentence dropped by a nap', () => {
  const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const heardBy = (env) => [env.fake.seen.scribe, env.fake.seen.google].flat().map(heardBytes);

  it('goes to no other service while it is being said, though its own fails and sound still comes', async () => {
    const env = await setup({ behaviour: { scribe: { text: 'x', dropAfter: 4 }, google: { text: 'Sızdı.' } } });
    const call = await env.call();
    for (let i = 0; i < 3; i += 1) call.session.sendAudio(loud());
    await vi.waitFor(() => expect(env.fake.seen.scribe[0]?.audio.length).toBe(3));
    call.session.discardInput();
    await after(200);
    expect(heardBy(env)).toEqual([3 * 3200]);
    expect(env.fake.seen.google).toHaveLength(0);
    // What stays open is the speech, which carries no sound of the user.
    expect(env.fake.seen.scribe[0].closed).toBe(true);
    expect(env.fake.seen.dialogue.filter(({ closed }) => !closed)).toHaveLength(env.fake.seen.open);
  });

  it('sends nothing that waited for a connection still being made', async () => {
    const env = await setup({ behaviour: { scribe: { text: 'x' }, google: { text: 'Sızdı.' } } });
    const call = await env.call();
    for (let i = 0; i < 6; i += 1) call.session.sendAudio(loud());
    call.session.discardInput();
    await after(300);
    expect(heardBy(env).reduce((sum, bytes) => sum + bytes, 0)).toBe(0);
    expect(env.fake.seen.google).toHaveLength(0);
  });

  it('is not handed on when its final words fail to come, and does not hold up the next line', async () => {
    const env = await setup({ behaviour: { scribe: { text: 'x', noAnswer: true }, google: { text: 'Sızdı.' } } });
    const call = await env.call();
    for (let i = 0; i < 6; i += 1) call.session.sendAudio(loud());
    for (let i = 0; i < 8; i += 1) call.session.sendAudio(quiet());
    await vi.waitFor(() => expect(env.fake.seen.scribe[0]?.committed).toBe(true));
    call.session.discardInput();
    call.session.speak('Tamam, uyuyorum.');
    await vi.waitFor(() => expect(call.lines).toEqual(['Tamam, uyuyorum.']));
    await after(1300);
    expect(env.fake.seen.google).toHaveLength(0);
    expect(call.words).toEqual([]);
    env.fake.behaviour.scribe = { text: 'Buradayım.' };
    expect((await call.say()).text).toBe('Buradayım.');
  });
});

describe('hearing for a phone', () => {
  const phone = async (options) => {
    const env = await setup(options);
    const sent = [];
    return { ...env, sent, hearing: createPhoneHearing({ ...env.voice.phone, send: (message) => sent.push(message) }) };
  };

  it('gives an address with a single-use code and never the key', async () => {
    const { hearing, sent } = await phone();
    await hearing.token('t1');
    expect(sent).toEqual([{ type: 'hearing.token', id: 't1', url: expect.stringContaining('token=once-1') }]);
    expect(JSON.stringify(sent)).not.toContain('secret');
  });

  it('says when the account is the problem', async () => {
    const { hearing, sent } = await phone({ behaviour: { token: { status: 401, body: { detail: { status: 'quota_exceeded', message: 'eleven-secret' } } } } });
    await hearing.token('t1');
    expect(sent).toEqual([{ type: 'hearing.token', id: 't1', error: { account: true, reason: 'ElevenLabs kotası bitti' } }]);
  });

  it('hears a sentence with Google and forgets a cancelled one', async () => {
    const { hearing, sent, fake } = await phone({ behaviour: { google: { text: 'Telefondan.' } } });
    hearing.start('a');
    hearing.audio(loud());
    hearing.drop();
    await hearing.end('a');
    hearing.start('b');
    hearing.audio(loud());
    await hearing.end('b');
    expect(sent).toEqual([{ type: 'hearing.text', id: 'b', text: 'Telefondan.' }]);
    expect(fake.seen.scribe).toHaveLength(0);
  });

  it('gives no address that was still being fetched when everything was dropped', async () => {
    const { hearing, sent } = await phone();
    const asked = hearing.token('t1');
    hearing.drop();
    await asked;
    expect(sent).toEqual([]);
    await hearing.token('t2');
    expect(sent).toEqual([expect.objectContaining({ id: 't2', url: expect.any(String) })]);
  });

  it('drops the sentence Google still works on, and only a new one does not', async () => {
    const { hearing, sent, fake } = await phone({ behaviour: { google: { text: 'Telefondan.', noAnswer: true } } });
    hearing.start('a');
    hearing.audio(loud());
    void hearing.end('a');
    await vi.waitFor(() => expect(fake.seen.google[0]?.audio).toHaveLength(1));
    hearing.drop();
    await vi.waitFor(() => expect(fake.seen.open).toBe(0));
    fake.behaviour.google = { text: 'Telefondan.' };
    hearing.start('b');
    hearing.audio(loud());
    const ended = hearing.end('b');
    hearing.start('c');
    await ended;
    expect(sent).toEqual([{ type: 'hearing.text', id: 'b', text: 'Telefondan.' }]);
    hearing.drop();
  });

  it('reports a Google failure once', async () => {
    const { hearing, sent } = await phone({ behaviour: { google: { refuse: { status: 403, body: 'PERMISSION_DENIED' } } } });
    hearing.start('a');
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await hearing.end('a');
    expect(sent).toEqual([{ type: 'hearing.text', id: 'a', error: { account: true, reason: 'Google anahtarı kabul edilmedi' } }]);
  });
});

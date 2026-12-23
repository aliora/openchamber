import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

import { pcm16ToWav } from '../dictation/audio.js';
import { pickSayVoice, readWavPcm16, synthesizeWithPiper, synthesizeWithSay } from './fallback-speech.js';
import { NOT_UNDERSTOOD, createFallbackVoiceSession, parseFallbackDecision } from './fallback-voice.js';

const loud = (ms) => {
  const buffer = Buffer.alloc(ms * 32);
  for (let offset = 0; offset < buffer.length; offset += 2) buffer.writeInt16LE(10000, offset);
  return buffer;
};
const silence = (ms) => Buffer.alloc(ms * 32);

const waitFor = async (predicate, timeoutMs = 3000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

const fakeTranscriber = (heard) => {
  const transcriber = new EventEmitter();
  transcriber.received = [];
  transcriber.appendPcm16 = (pcm) => transcriber.received.push(pcm);
  transcriber.commit = () => setImmediate(() => transcriber.emit('transcript', { transcript: heard.shift() ?? '' }));
  transcriber.close = vi.fn();
  return transcriber;
};

const setup = ({ heard = [], partials, answers = [], speechMs = 100, withThink = true, synthesize: synthesizeImpl } = {}) => {
  const transcriber = fakeTranscriber(heard);
  if (partials) transcriber.partial = vi.fn(async () => partials.shift() ?? '');
  const think = vi.fn(async () => {
    const answer = answers.shift();
    if (answer instanceof Error) throw answer;
    return answer ?? '{"say":"Tamam.","tool":null}';
  });
  const synthesize = vi.fn(synthesizeImpl ?? (async () => Buffer.alloc(speechMs * 48)));
  const session = createFallbackVoiceSession({
    openTranscriber: async () => transcriber,
    think: withThink ? think : undefined,
    synthesize,
    logger: { warn: () => {}, info: () => {} },
  });
  const events = [];
  for (const name of ['inputPartial', 'inputTranscript', 'outputTranscript', 'turnComplete', 'interrupted', 'toolCall']) {
    session.on(name, (payload) => events.push({ name, payload }));
  }
  const audio = [];
  session.on('audio', (chunk) => audio.push(chunk));
  const said = () => events.filter((event) => event.name === 'outputTranscript').map((event) => event.payload.text);
  const speakUtterance = (ms = 400) => {
    session.sendAudio(loud(ms));
    for (let i = 0; i < 7; i += 1) session.sendAudio(silence(100));
  };
  return { session, transcriber, think, synthesize, events, audio, said, speakUtterance };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('parseFallbackDecision', () => {
  it('reads the say line and a known tool, and drops anything else', () => {
    expect(parseFallbackDecision('```json\n{"say":"","tool":{"name":"status","args":{}}}\n```')).toEqual({ say: '', tool: { name: 'status', args: {} } });
    expect(parseFallbackDecision('{"say":"Merhaba.","tool":{"name":"rm_rf","args":{}}}')).toEqual({ say: 'Merhaba.', tool: null });
    expect(parseFallbackDecision('{"say":"","tool":{"name":"delegate","args":"x"}}')).toEqual({ say: '', tool: { name: 'delegate', args: {} } });
  });

  it('turns text that is not the JSON shape into a request to repeat', () => {
    expect(parseFallbackDecision('Tabii, hemen bakıyorum!')).toEqual({ say: NOT_UNDERSTOOD, tool: null });
    expect(parseFallbackDecision('{"say": "yarım')).toEqual({ say: NOT_UNDERSTOOD, tool: null });
    expect(parseFallbackDecision('{"say":"","tool":null}')).toEqual({ say: NOT_UNDERSTOOD, tool: null });
  });
});

describe('fallback voice session', () => {
  it('hears an utterance once the speaker pauses, runs the tool and speaks its result', async () => {
    const env = setup({ heard: ['durum ne'], answers: ['{"say":"Bakayım.","tool":{"name":"status","args":{}}}'] });
    await env.session.connect();
    env.speakUtterance();
    await waitFor(() => env.events.some((event) => event.name === 'toolCall'));
    const [call] = env.events.find((event) => event.name === 'toolCall').payload;
    expect(call).toMatchObject({ name: 'status', args: {} });
    expect(env.events[0]).toEqual({ name: 'inputTranscript', payload: { text: 'durum ne', utterance: 1 } });
    expect(env.think.mock.calls[0][0]).toEqual({ text: 'durum ne', history: [] });
    env.session.sendToolResponse([{ id: call.id, name: 'status', response: { summary: 'Gate logları sürüyor.' } }]);
    await waitFor(() => env.events.at(-1)?.name === 'turnComplete');
    expect(env.said()).toEqual(['Gate logları sürüyor.']);
    expect(Buffer.concat(env.audio).length).toBe(100 * 48);
  });

  it('keeps the start of the word that crossed the speech threshold', async () => {
    const env = setup({ heard: ['merhaba'] });
    await env.session.connect();
    env.session.sendAudio(silence(100));
    env.speakUtterance(300);
    await waitFor(() => env.transcriber.received.length === 1);
    expect(env.transcriber.received[0].length).toBe((100 + 300 + 600) * 32);
  });

  it('shows the words of a sentence still being said, then the final ones under the same number', async () => {
    const env = setup({ heard: ['gate loglarına bak'], partials: ['Gate', 'Gate, lokum', 'gate loglarına', 'gate loglarına bak'] });
    await env.session.connect();
    env.session.sendAudio(loud(400));
    for (let requests = 1; requests <= 3; requests += 1) {
      await waitFor(() => env.transcriber.partial.mock.calls.length === requests);
      await tick();
      env.session.sendAudio(loud(400));
    }
    await waitFor(() => env.events.length === 2);
    expect(env.events.map((event) => event.payload)).toEqual([{ text: 'Gate,', utterance: 1 }, { text: 'gate loglarına', utterance: 1 }]);
    env.session.sendAudio(silence(600));
    await waitFor(() => env.events.some((event) => event.name === 'inputTranscript'));
    expect(env.events[2]).toEqual({ name: 'inputTranscript', payload: { text: 'gate loglarına bak', utterance: 1 } });
  });

  it('drops the open sentence on mute, takes back its live words and hears the next one normally', async () => {
    const env = setup({ heard: ['evet'], partials: ['sil', 'sil'] });
    await env.session.connect();
    env.session.sendAudio(loud(400));
    await tick();
    env.session.sendAudio(loud(400));
    await waitFor(() => env.events.length === 1);
    env.session.discardInput();
    expect(env.events[1]).toEqual({ name: 'inputPartial', payload: { text: '', utterance: 1 } });
    env.session.sendAudio(silence(1000));
    await tick();
    expect(env.transcriber.received).toHaveLength(0);

    env.speakUtterance();
    await waitFor(() => env.events.some((event) => event.name === 'inputTranscript'));
    expect(env.events[2].payload).toEqual({ text: 'evet', utterance: 2 });
  });

  it('drops a finished sentence whose words are still being recognised, and still answers its speechEnded', async () => {
    const env = setup({ heard: ['her şeyi sil', 'evet'] });
    const heard = [];
    env.session.on('heard', ({ text }) => heard.push(text));
    await env.session.connect();
    env.speakUtterance();
    env.session.discardInput();
    env.speakUtterance();
    await waitFor(() => heard.length === 2);
    expect(heard).toEqual(['', 'evet']);
    expect(env.think).toHaveBeenCalledTimes(1);
  });

  it('takes back the words it showed when the finished sentence turns out to be nothing', async () => {
    const env = setup({ heard: [''], partials: ['hım', 'hım'] });
    await env.session.connect();
    env.session.sendAudio(loud(400));
    await tick();
    env.session.sendAudio(loud(400));
    await waitFor(() => env.events.length === 1);
    env.session.sendAudio(silence(600));
    await waitFor(() => env.events.length > 1);
    expect(env.events[1]).toEqual({ name: 'inputPartial', payload: { text: '', utterance: 1 } });
    expect(env.think).not.toHaveBeenCalled();
  });

  it('overlaps interim requests as far as the engine allows and drops an answer older than the last one', async () => {
    const env = setup({ partials: [] });
    const answers = [];
    env.transcriber.partialsAtOnce = 3;
    env.transcriber.partial = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    await env.session.connect();
    for (let i = 0; i < 4; i += 1) env.session.sendAudio(loud(400));
    expect(answers).toHaveLength(3);
    answers[0]('bir');
    await tick();
    answers[2]('bir iki üç');
    await tick();
    answers[1]('bir iki');
    await tick();
    expect(env.events.map((event) => event.payload.text)).toEqual(['bir']);
  });

  it('asks for interim words one at a time after a failure', async () => {
    const env = setup({ partials: [] });
    const answers = [];
    env.transcriber.partialsAtOnce = 3;
    env.transcriber.partial = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    await env.session.connect();
    env.session.sendAudio(loud(400));
    answers[0]('');
    await tick();
    env.session.sendAudio(loud(400));
    env.session.sendAudio(loud(400));
    expect(answers).toHaveLength(2);
    answers[1]('bir');
    await tick();
    env.session.sendAudio(loud(400));
    env.session.sendAudio(loud(400));
    expect(answers).toHaveLength(4);
  });

  it('ignores a click too short to be speech', async () => {
    const env = setup({ heard: ['altyazı'] });
    await env.session.connect();
    env.speakUtterance(100);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.transcriber.received).toHaveLength(0);
  });

  it('asks to repeat broken JSON, and says what failed when the model itself fails', async () => {
    const env = setup({ answers: ['{"say": "Tamam', new Error('generation-timeout'), new Error("You've hit your 5-hour limit · resets 2:40am (Europe/Istanbul)")] });
    await env.session.connect();
    env.session.sendText('bir şey');
    env.session.sendText('başka bir şey');
    env.session.sendText('üçüncü');
    await waitFor(() => env.said().length === 3);
    expect(env.said()).toEqual([NOT_UNDERSTOOD, 'Cevap zamanında gelmedi; biraz sonra yeniden deneyelim.', "Claude'un 5 saatlik kotası doldu; 02:40 itibarıyla yenileniyor."]);
    expect(env.events.some((event) => event.name === 'toolCall')).toBe(false);
  });

  it('says the refusal a tool returns and nothing after delegate', async () => {
    const env = setup({
      answers: ['{"say":"Onaylıyorum.","tool":{"name":"approve_pending","args":{"decision":"approve"}}}', '{"say":"Bakıyorum.","tool":{"name":"delegate","args":{"request":"loglara bak"}}}'],
    });
    await env.session.connect();
    env.session.on('toolCall', ([call]) => {
      const response = call.name === 'approve_pending' ? { ok: false, reason: 'ekrandan onay gerekiyor' } : { started: true };
      setImmediate(() => env.session.sendToolResponse([{ id: call.id, name: call.name, response }]));
    });
    env.session.sendText('evet');
    env.session.sendText('loglara bak');
    await waitFor(() => env.events.filter((event) => event.name === 'turnComplete').length === 2);
    expect(env.said()).toEqual(['ekrandan onay gerekiyor']);
  });

  it('gives the model the last turns as context', async () => {
    const env = setup({ answers: ['{"say":"Merhaba.","tool":null}'] });
    await env.session.connect();
    env.session.speak('İzin istiyor: ls');
    env.session.sendText('selam');
    env.session.sendText('evet');
    await waitFor(() => env.think.mock.calls.length === 2);
    expect(env.think.mock.calls[1][0].history).toEqual(['Vega: İzin istiyor: ls', 'Kullanıcı: selam', 'Vega: Merhaba.']);
  });

  it('keeps a sentence whole when a line starts playing in the middle of it', async () => {
    const env = setup({ heard: ['bana bir kediyi anlat'], speechMs: 3000 });
    await env.session.connect();
    env.session.sendAudio(loud(500));
    env.session.speak('Şöyle bir bakalım.');
    await waitFor(() => env.audio.length > 0);
    env.session.sendAudio(loud(200));
    expect(env.events.some((event) => event.name === 'interrupted')).toBe(false);
    env.session.sendAudio(loud(200));
    expect(env.events.some((event) => event.name === 'interrupted')).toBe(true);
    env.session.sendAudio(silence(600));
    await waitFor(() => env.events.some((event) => event.name === 'inputTranscript'));
    expect(env.transcriber.received.map((pcm) => pcm.length / 32)).toEqual([1500]);
  });

  it('ends a sentence cut by silence while a line is playing', async () => {
    const env = setup({ heard: ['yarım cümle'], speechMs: 300 });
    await env.session.connect();
    env.session.sendAudio(loud(500));
    env.session.speak('Tamam, bakıyorum.');
    await waitFor(() => env.audio.length > 0);
    env.session.sendAudio(silence(700));
    await waitFor(() => env.events.some((event) => event.name === 'inputTranscript'));
    expect(env.events.some((event) => event.name === 'interrupted')).toBe(false);
  });

  it('stops speaking when the user talks over it for 300 ms and hears what they say', async () => {
    const env = setup({ heard: ['dur'], speechMs: 3000 });
    await env.session.connect();
    env.session.speak('Uzun bir cümle.');
    env.session.speak('Kuyrukta bekleyen cümle.');
    await waitFor(() => env.audio.length > 0);
    env.session.sendAudio(loud(200));
    expect(env.events.some((event) => event.name === 'interrupted')).toBe(false);
    env.session.sendAudio(loud(100));
    expect(env.events.some((event) => event.name === 'interrupted')).toBe(true);
    const sentBeforeStop = env.audio.length;
    for (let i = 0; i < 7; i += 1) env.session.sendAudio(silence(100));
    await waitFor(() => env.events.some((event) => event.name === 'inputTranscript'));
    await waitFor(() => env.said().length === 2);
    expect(env.said()).toEqual(['Uzun bir cümle.', 'Tamam.']);
    expect(sentBeforeStop).toBeLessThan(30);
  });

  it('keeps the words said over Vega before the pauses between them let the barge-in fire', async () => {
    const env = setup({ heard: ['docker loglarına bak'], speechMs: 5000 });
    await env.session.connect();
    env.session.speak('Uzun bir cümle.');
    await waitFor(() => env.audio.length > 0);
    for (const ms of [200, 200]) {
      env.session.sendAudio(loud(ms));
      env.session.sendAudio(silence(100));
    }
    env.session.sendAudio(loud(300));
    expect(env.events.some((event) => event.name === 'interrupted')).toBe(true);
    for (let i = 0; i < 7; i += 1) env.session.sendAudio(silence(100));
    await waitFor(() => env.transcriber.received.length === 1);
    expect(env.transcriber.received[0].length).toBe((200 + 100 + 200 + 100 + 300 + 600) * 32);
  });
});

describe('fallback voice without its own model', () => {
  it('only hears: the words and the end of the turn, nothing spoken', async () => {
    const env = setup({ heard: ['pixel loglarına bak'], withThink: false });
    await env.session.connect();
    env.speakUtterance();
    await waitFor(() => env.events.some((event) => event.name === 'turnComplete'));
    expect(env.events.map((event) => event.name)).toEqual(['inputTranscript', 'turnComplete']);
    expect(env.events[0].payload).toEqual({ text: 'pixel loglarına bak', utterance: 1 });
    expect(env.synthesize).not.toHaveBeenCalled();
  });

  it('says speech ended before the words are heard, so a line spoken then plays first', async () => {
    const env = setup({ heard: ['pixel loglarına bak'], withThink: false });
    await env.session.connect();
    const ended = [];
    env.session.on('speechEnded', (payload) => {
      ended.push(payload);
      env.session.speak('Bakıyorum.');
    });
    env.speakUtterance(700);
    await waitFor(() => env.events.filter((event) => event.name === 'turnComplete').length === 2);
    expect(ended).toEqual([{ speechMs: 700 }]);
    expect(env.events.map((event) => event.name)).toEqual(['outputTranscript', 'turnComplete', 'inputTranscript', 'turnComplete']);
  });

  it('synthesizes a prepared line at once and does not ask for its sound again when it is spoken', async () => {
    const env = setup({ withThink: false, speechMs: 300 });
    await env.session.connect();
    env.session.speak('Şu an çalışıyor.');
    env.session.prepare('Bitti.');
    expect(env.synthesize.mock.calls.map(([text]) => text)).toEqual(['Şu an çalışıyor.', 'Bitti.']);
    env.session.speak('Bitti.');
    await waitFor(() => env.said().length === 2);
    expect(env.said()).toEqual(['Şu an çalışıyor.', 'Bitti.']);
    expect(env.synthesize).toHaveBeenCalledTimes(2);
  });

  it('goes on with the next part when one has no sound', async () => {
    const env = setup({
      withThink: false,
      synthesize: async (text) => {
        if (text === 'Bir.') throw new Error('no voice');
        return Buffer.alloc(50 * 48);
      },
    });
    await env.session.connect();
    env.session.speak('Bir. İki. Üç.');
    await waitFor(() => env.events.some((event) => event.name === 'turnComplete'));
    expect(env.said()).toEqual([' İki. Üç.']);
  });

  it('synthesizes the first sentence and the rest at once and plays them in order', async () => {
    const pending = [];
    const env = setup({
      withThink: false,
      synthesize: (text) =>
        new Promise((resolve) => {
          pending.push({ text, resolve });
        }),
    });
    await env.session.connect();
    env.session.speak('Bir. İki. Üç.');
    await waitFor(() => pending.length === 2);
    expect(pending.map((call) => call.text)).toEqual(['Bir.', 'İki. Üç.']);
    pending[1].resolve(Buffer.alloc(50 * 48));
    pending[0].resolve(Buffer.alloc(50 * 48));
    await waitFor(() => env.events.some((event) => event.name === 'turnComplete'));
    expect(env.said()).toEqual(['Bir.', ' İki. Üç.']);
    expect(env.events.filter((event) => event.name === 'turnComplete')).toHaveLength(1);
  });
});

describe('fallback speech', () => {
  it('reads PCM after the extra chunks say writes before data', () => {
    const pcm = Buffer.from([1, 0, 2, 0, 3, 0]);
    const wav = pcm16ToWav(pcm, 24000);
    const withExtraChunk = Buffer.concat([wav.subarray(0, 36), Buffer.from('FLLR'), Buffer.from([4, 0, 0, 0, 0, 0, 0, 0]), wav.subarray(36)]);
    expect(readWavPcm16(withExtraChunk)).toEqual({ pcm, sampleRate: 24000 });
  });

  it('runs say without a shell and passes the text on stdin', async () => {
    let stdin = '';
    const spawnImpl = vi.fn((command, args) => {
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = { end: (text) => { stdin = text; } };
      const file = args[args.indexOf('-o') + 1];
      setImmediate(async () => {
        const fs = await import('node:fs/promises');
        await fs.writeFile(file, pcm16ToWav(Buffer.alloc(480), 24000));
        child.emit('close', 0);
      });
      return child;
    });
    const pcm = await synthesizeWithSay('"; rm -rf ~ ; echo "', { voice: 'Yelda', spawnImpl });
    expect(pcm.length).toBe(480);
    expect(spawnImpl.mock.calls[0][0]).toBe('say');
    expect(spawnImpl.mock.calls[0][1]).toEqual(['-v', 'Yelda', '-o', expect.any(String), '--file-format=WAVE', '--data-format=LEI16@24000', '-f', '-']);
    expect(spawnImpl.mock.calls[0][2].shell).toBeUndefined();
    expect(stdin).toBe('"; rm -rf ~ ; echo "');
  });

  const VOICES = [
    { name: 'Albert', locale: 'en_US' },
    { name: 'Yelda', locale: 'tr_TR' },
    { name: 'Daniel', locale: 'en_GB' },
    { name: 'Samantha', locale: 'en_US' },
  ];

  it('speaks Turkish in the configured voice and English in a plain installed English voice', () => {
    expect(pickSayVoice('Takipte iş yok.', { turkishVoice: 'Yelda', voices: VOICES })).toBe('Yelda');
    expect(pickSayVoice('I checked the gate logs, nothing is running.', { turkishVoice: 'Yelda', voices: VOICES })).toBe('Samantha');
  });

  it('keeps the Turkish voice for a line with no telling word or no voice of its language', () => {
    expect(pickSayVoice('Tamam.', { turkishVoice: 'Yelda', voices: VOICES })).toBe('Yelda');
    expect(pickSayVoice('The job is still running.', { turkishVoice: 'Yelda', voices: [VOICES[1]] })).toBe('Yelda');
  });

  it('asks Piper for Turkish and lets the dictation catalog pick a model for English', async () => {
    const synthesizeSpeech = vi.fn(async () => ({ audio: pcm16ToWav(Buffer.alloc(48), 24000) }));
    await synthesizeWithPiper('Takipte iş yok.', { synthesizeSpeech });
    await synthesizeWithPiper('The job is still running.', { synthesizeSpeech });
    expect(synthesizeSpeech.mock.calls.map(([request]) => request)).toEqual([
      { text: 'Takipte iş yok.', model: 'piper-tr_TR-dfki-medium' },
      { text: 'The job is still running.', language: 'auto' },
    ]);
  });

  it('speaks the transcriber line when nothing can hear', async () => {
    const env = setup();
    await env.session.connect();
    env.transcriber.emit('unavailable', { line: 'Yazarak devam edebilirsin.' });
    await waitFor(() => env.events.at(-1)?.name === 'turnComplete');
    expect(env.said()).toEqual(['Yazarak devam edebilirsin.']);
    expect(env.think).not.toHaveBeenCalled();
  });
});

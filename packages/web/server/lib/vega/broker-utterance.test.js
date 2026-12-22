import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBroker } from './broker.js';
import { createJobStore } from './jobs.js';
import { ACK_LINES } from './spoken-reply.js';

class Client extends EventEmitter {
  readyState = 1;
  messages = [];

  send(data) {
    if (!Buffer.isBuffer(data)) this.messages.push(JSON.parse(data));
  }

  say(message) {
    this.emit('message', Buffer.from(JSON.stringify(message)), false);
  }

  of(type) {
    return this.messages.filter((message) => message.type === type);
  }
}

class Voice extends EventEmitter {
  spoken = [];
  stopped = 0;

  async connect() {}
  sendAudio() {}
  sendText() {}
  close() {}
  stopSpeaking() {
    this.stopped += 1;
  }
  speak(text) {
    this.spoken.push(text);
    setImmediate(() => {
      this.emit('outputTranscript', { text });
      this.emit('audio', Buffer.alloc(2));
      this.emit('turnComplete');
    });
  }
}

const cleanups = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const setup = async ({ capabilities = ['utterance'], knownNames } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-utterance-'));
  const voice = new Voice();
  const turns = [];
  const talker = {
    sessionId: 'ses_t',
    warm: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    onEvent: vi.fn(),
    say: vi.fn((input, onSentence) => new Promise((resolve) => turns.push({ ...input, onSentence, resolve }))),
  };
  const brain = { sent: [], sessionId: 'ses_b', send: async (text) => void brain.sent.push(text), close() {}, isBrain: (_host, id) => id === 'ses_b' };
  let hub;
  const hosts = {
    list: () => [{ id: 'local', label: 'Mac', online: true }],
    labelOf: () => 'Mac',
    execute: vi.fn(async (_host, action) => (action === 'session.messages' ? { messages: [{ text: 'Diskte iki yüz gigabayt boş.' }] } : { projects: [{ label: 'Orman Feneri' }] })),
    getJson: vi.fn(async () => ({ sessions: [] })),
    replyPermission: vi.fn(async () => {}),
    subscribe: (_host, listener) => {
      hub = listener;
      return () => {};
    },
  };
  const broker = createBroker({
    createGemini: () => {
      throw new Error('not used');
    },
    createFallback: () => voice,
    brain,
    talker,
    speechOut: { warm: async () => {} },
    jobs: createJobStore({ persistPath: path.join(dir, 'jobs.json') }),
    hosts,
    manager: { summarize: async () => '' },
    settings: () => ({ silenceTimeoutSec: 90, voiceApprovable: [], criticalPatterns: [], knownNames }),
    getApiKey: () => null,
    honestyLogPath: path.join(dir, 'honesty.log'),
    auditLogPath: path.join(dir, 'audit.jsonl'),
    logger: { info() {}, warn() {} },
  });
  cleanups.push(async () => {
    await broker.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const client = new Client();
  broker.attachClient(client);
  client.say({ type: 'hello', clientId: 'phone', platform: 'ios', capabilities });
  client.say({ type: 'wake' });
  await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('listening'));
  const hear = async (id, text, extra = {}) => {
    const before = turns.length;
    client.say({ type: 'utterance', id, text, final: true, startedAgoMs: 800, ...extra });
    await vi.waitFor(() => expect(turns.length).toBe(before + 1));
    return turns.at(-1);
  };
  return { broker, client, voice, talker, hosts, brain, turns, hear, emit: (event) => hub(event) };
};

describe('sentences the client heard itself', () => {
  it('says each sentence of the fast answer without waiting for the rest', async () => {
    const { hear, voice, brain } = await setup();
    const turn = await hear('u1', 'Derleme bitti mi?');
    expect(turn.snapshot).toContain('Mac açık');
    turn.onSentence('Evet, bitti.');
    await vi.waitFor(() => expect(voice.spoken).toEqual(['Evet, bitti.']));
    turn.resolve({ status: 'done', text: 'Evet, bitti.', handoff: null });
    expect(brain.sent).toEqual([]);
  });

  it('hands work to the brain, says its result and gives it to the next answer', async () => {
    const { hear, voice, brain, emit } = await setup();
    const turn = await hear('u1', 'Diskte ne kadar yer var?');
    turn.onSentence('Hemen bakıyorum.');
    turn.resolve({ status: 'done', text: '', handoff: 'Mac diskindeki boş yeri ölç' });
    await vi.waitFor(() => expect(brain.sent).toEqual(['Mac diskindeki boş yeri ölç']));
    const meanwhile = await hear('u2', 'Bitti mi?');
    expect(meanwhile.snapshot).toContain('Arkada yapılan: Mac diskindeki boş yeri ölç');
    meanwhile.resolve({ status: 'done', text: '', handoff: null });
    emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
    await vi.waitFor(() => expect(voice.spoken).toContain('Diskte iki yüz gigabayt boş.'), { timeout: 3000 });
    expect((await hear('u3', 'Yeter mi?')).snapshot).toContain('SONUÇ');
  });

  it('answers an utterance once when it arrives again after a reconnect', async () => {
    const { hear, client, turns } = await setup();
    await hear('u1', 'Selam');
    client.say({ type: 'utterance', id: 'u1', text: 'Selam', final: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(turns).toHaveLength(1);
  });

  it('joins a sentence the user went on with before the answer began', async () => {
    const { hear, client } = await setup();
    await hear('u1', 'Lens testlerini');
    const turn = await hear('u2', 'tekrar çalıştır', { continues: 'u1' });
    expect(turn.text).toBe('Lens testlerini tekrar çalıştır');
    expect(client.of('transcript').filter((line) => line.id === 'said-u1').at(-1)).toMatchObject({ text: '', final: true });
  });

  it('does not join once the answer began', async () => {
    const { hear, voice } = await setup();
    voice.speak = (text) => {
      voice.emit('outputTranscript', { text });
      voice.emit('audio', Buffer.alloc(2));
    };
    (await hear('u1', 'Selam')).onSentence('Selam.');
    expect((await hear('u2', 'nasılsın', { continues: 'u1' })).text).toBe('nasılsın');
  });

  // The words of a line are shown as soon as its sound is on the way; the test decides when the sound comes.
  const silentVoice = (voice) => {
    voice.speak = (text) => {
      voice.spoken.push(text);
      voice.emit('outputTranscript', { text });
    };
    voice.stopSpeaking = () => voice.emit('interrupted');
  };

  it.each([true, false])('joins a sentence whose answer was written but not heard yet (live words first: %s)', async (live) => {
    const { hear, client, voice, brain } = await setup();
    silentVoice(voice);
    const first = await hear('u1', 'Lens testlerini');
    first.onSentence('Lens testlerine bakıyorum.');
    first.onSentence('Birazdan söylerim.');
    first.resolve({ status: 'done', text: '', handoff: 'Lens testlerine bak' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (live) client.say({ type: 'utterance', id: 'u2', text: 'tekrar', final: false });
    const second = await hear('u2', 'tekrar çalıştır', { continues: 'u1' });
    expect(second.text).toBe('Lens testlerini tekrar çalıştır');
    first.onSentence('Geç kalan cümle.');
    second.onSentence('Testleri çalıştırıyorum.');
    second.resolve({ status: 'done', text: '', handoff: 'Lens testlerini tekrar çalıştır' });
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toBe('Testleri çalıştırıyorum.'));
    expect(brain.sent).toEqual([]);
    voice.emit('audio', Buffer.alloc(2));
    voice.emit('turnComplete');
    await vi.waitFor(() => expect(brain.sent).toEqual(['Lens testlerini tekrar çalıştır']));
    expect(voice.spoken).toEqual(['Lens testlerine bakıyorum.', 'Testleri çalıştırıyorum.']);
    const shown = new Map(client.of('transcript').map((line) => [line.id, line.text]));
    expect([...shown.values()].filter(Boolean)).toEqual(['Lens testlerini tekrar çalıştır', 'Testleri çalıştırıyorum.']);
  });

  it('joins a sentence after a mere acknowledgement', async () => {
    const { hear, voice } = await setup();
    await hear('u1', 'Lens testlerini');
    await vi.waitFor(() => expect(voice.spoken).toHaveLength(1), { timeout: 2500 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await hear('u2', 'tekrar çalıştır', { continues: 'u1' })).text).toBe('Lens testlerini tekrar çalıştır');
  });

  it.each([
    ['a separate sentence', { text: 'Bir de saat kaç?' }],
    ['noise without words', { text: '' }],
  ])('still starts the work when its announcement was cut by %s', async (_what, next) => {
    const { hear, client, voice, brain } = await setup();
    silentVoice(voice);
    const first = await hear('u1', 'Loglara bak');
    first.onSentence('Loglara bakıyorum.');
    first.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(brain.sent).toEqual([]);
    client.say({ type: 'utterance', id: 'u2', final: true, ...next });
    await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak']));
  });

  describe('while the user goes on with the sentence', () => {
    const goOn = (client, text = '') => client.say({ type: 'utterance', id: 'u2', text, final: false, continues: 'u1' });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    it('keeps the turn open past the acknowledgement delay and joins the late rest', async () => {
      const { hear, client, voice, brain } = await setup();
      const first = await hear('u1', 'Lens testlerini');
      goOn(client);
      first.onSentence('Lens testlerine bakıyorum.');
      first.resolve({ status: 'done', text: '', handoff: 'Lens testlerine bak' });
      await new Promise((resolve) => setTimeout(resolve, 1700));
      expect(voice.spoken).toEqual([]);
      expect((await hear('u2', 'tekrar çalıştır', { continues: 'u1' })).text).toBe('Lens testlerini tekrar çalıştır');
      expect(brain.sent).toEqual([]);
      expect(client.of('transcript').filter((line) => line.id === 'said-u2').map((line) => line.text)).toEqual(['Lens testlerini tekrar çalıştır']);
    });

    it('says the whole answer when the sound was noise', async () => {
      const { hear, client, voice, brain } = await setup();
      const first = await hear('u1', 'Loglara bak');
      goOn(client);
      first.onSentence('Loglara bakıyorum.');
      first.onSentence('Birazdan söylerim.');
      first.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
      await settle();
      expect(brain.sent).toEqual([]);
      client.say({ type: 'utterance', id: 'u2', text: '', final: true });
      await vi.waitFor(() => expect(voice.spoken).toEqual(['Loglara bakıyorum.', 'Birazdan söylerim.']));
      expect(brain.sent).toEqual(['Loglara bak']);
    });

    it('starts work without an announcement when the sound was noise', async () => {
      const { hear, client, voice, brain } = await setup();
      const first = await hear('u1', 'Loglara bak');
      goOn(client);
      first.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
      await settle();
      expect(voice.spoken).toEqual([]);
      client.say({ type: 'utterance', id: 'u2', text: '', final: true });
      await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak']));
      expect(ACK_LINES).toContain(voice.spoken[0]);
    });

    it('answers when the rest never comes', async () => {
      const { hear, client, voice } = await setup();
      const first = await hear('u1', 'Selam');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      goOn(client);
      first.onSentence('Selam.');
      await vi.advanceTimersByTimeAsync(7900);
      expect(voice.spoken).toEqual([]);
      await vi.advanceTimersByTimeAsync(200);
      expect(voice.spoken).toEqual(['Selam.']);
    });

    it('does not keep back the rest of an answer the user already hears', async () => {
      const { hear, client, voice } = await setup();
      const first = await hear('u1', 'Selam');
      first.onSentence('Selam.');
      await settle();
      goOn(client);
      first.onSentence('Nasılsın?');
      await vi.waitFor(() => expect(voice.spoken).toEqual(['Selam.', 'Nasılsın?']), { timeout: 2500 });
    });
  });

  it('starts no work the user stopped before hearing of it', async () => {
    const { hear, client, voice, brain } = await setup();
    silentVoice(voice);
    const first = await hear('u1', 'Loglara bak');
    first.onSentence('Loglara bakıyorum.');
    first.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    client.say({ type: 'interrupt' });
    await hear('u2', 'Selam');
    expect(brain.sent).toEqual([]);
  });

  it('gives the fast model the project and machine names', async () => {
    const { hear } = await setup();
    const { snapshot } = await hear('u1', 'Selam');
    expect(snapshot).toMatch(/^Adlar: OpenChamber, Vega, Opus, Sonnet, Haiku, Mac, Orman Feneri\.$/m);
  });

  it('tells the client and the fast model the names the user listed', async () => {
    const { client, hear } = await setup({ knownNames: ['Mavi Fener'] });
    expect((await hear('u1', 'Selam')).snapshot).toMatch(/^Adlar: OpenChamber, Vega, Opus, Sonnet, Haiku, Mavi Fener, Mac, Orman Feneri\.$/m);
    expect(client.of('names')[0].names).toContain('Mavi Fener');
    expect(client.of('names').at(-1).names).toContain('Orman Feneri');
  });

  it('stops talking as soon as the user starts', async () => {
    const { client, voice, hear } = await setup();
    voice.speak = (text) => void voice.spoken.push(text);
    const turn = await hear('u1', 'Anlat');
    turn.onSentence('Uzun bir hikâye.');
    turn.onSentence('Devamı var.');
    expect(voice.spoken).toEqual(['Uzun bir hikâye.']);
    client.say({ type: 'utterance', id: 'u2', text: 'Dur', final: false });
    expect(voice.stopped).toBe(1);
    voice.emit('turnComplete');
    expect(voice.spoken).toEqual(['Uzun bir hikâye.']);
  });

  it('gives the sentence itself to the brain when the fast model is slow', async () => {
    const { hear, brain } = await setup();
    (await hear('u1', 'Loglara bak')).resolve({ status: 'slow' });
    await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak']));
  });

  it('acknowledges once, and only an answer slower than a second and a half', async () => {
    const { hear, voice } = await setup();
    const turn = await hear('u1', 'Loglara bak');
    expect(voice.spoken).toEqual([]);
    await vi.waitFor(() => expect(voice.spoken).toHaveLength(1), { timeout: 2500 });
    expect(ACK_LINES).toContain(voice.spoken[0]);
    turn.resolve({ status: 'slow' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(voice.spoken).toHaveLength(1);
  });

  it('acknowledges a handoff the fast model said nothing about', async () => {
    const { hear, voice } = await setup();
    (await hear('u1', 'Loglara bak')).resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
    await vi.waitFor(() => expect(voice.spoken).toHaveLength(1));
    expect(ACK_LINES).toContain(voice.spoken[0]);
  });

  it('says nothing about a sentence once Vega sleeps', async () => {
    const { broker, hear, voice, talker, client } = await setup();
    await hear('u1', 'Loglara bak');
    client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(broker.state).toBe('asleep'));
    expect(talker.cancel).toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 1700));
    expect(voice.spoken).toEqual([]);
  });

  it('forgets the fast session together with the history', async () => {
    const { broker, talker } = await setup();
    await broker.clearHistory();
    expect(talker.forget).toHaveBeenCalledOnce();
  });

  it('refuses a permission the fast session asks for', async () => {
    const { emit, hosts } = await setup();
    emit({ type: 'permission.asked', data: { sessionID: 'ses_t', id: 'p-9', action: 'bash' } });
    expect(hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_t', 'p-9', 'reject');
  });

  const askPermission = async ({ emit, voice }) => {
    emit({ type: 'session.created', data: { sessionID: 'ses_child', info: { id: 'ses_child', parentID: 'ses_b', title: 'Alt iş', directory: '/w' } } });
    emit({ type: 'permission.asked', data: { sessionID: 'ses_child', id: 'p-1', action: 'bash', metadata: { input: { command: 'ls' } }, message: 'bash: ls' } });
    await vi.waitFor(() => expect(voice.spoken).toHaveLength(1), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  it('takes a yes said after the permission was read', async () => {
    const env = await setup();
    await askPermission(env);
    env.client.say({ type: 'utterance', id: 'u1', text: 'evet', final: true, startedAgoMs: 0 });
    await vi.waitFor(() => expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_child', 'p-1', 'once'));
    expect(env.talker.say).not.toHaveBeenCalled();
  });

  it('does not take a yes begun before the permission was read', async () => {
    const env = await setup();
    await askPermission(env);
    const turn = await env.hear('u1', 'evet', { startedAgoMs: 60000 });
    expect(turn.text).toBe('evet');
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('leaves a client without the capability on the old path', async () => {
    const { client, brain, talker } = await setup({ capabilities: [] });
    client.say({ type: 'text', text: 'loglara bak' });
    await vi.waitFor(() => expect(brain.sent).toEqual(['loglara bak']));
    expect(talker.say).not.toHaveBeenCalled();
  });
});

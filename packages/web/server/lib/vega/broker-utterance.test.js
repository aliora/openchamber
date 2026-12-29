import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBroker } from './broker.js';
import { createConversationLog } from './conversation-log.js';
import { startFakeVoiceServices } from './fake-voice-services.js';
import { createJobStore } from './jobs.js';
import { OWN_WORK_PHRASES, PHRASES } from './narrator-phrases.js';
import { ACK_LINES } from './spoken-reply.js';
import { createTodayApprovals } from './today-approvals.js';
import { createVegaVoice } from './voice.js';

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

const FAKE = { toFake: ['setTimeout', 'clearTimeout', 'Date'] };

const cleanups = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const setup = async ({ capabilities = ['utterance'], knownNames, awake = true, todayFile, grantAllowed = true, device, createVoice, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-utterance-')) } = {}) => {
  const voice = createVoice?.() ?? new Voice();
  const turns = [];
  const talker = {
    sessionId: 'ses_t',
    warm: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    onEvent: vi.fn(),
    say: vi.fn((input, onSentence) => new Promise((resolve) => turns.push({ ...input, onSentence, resolve }))),
  };
  const brain = { sent: [], hostId: 'local', sessionId: 'ses_b', send: async (text) => void brain.sent.push(text), close() {}, isBrain: (_host, id) => id === 'ses_b' };
  let hub;
  const hosts = {
    list: () => [{ id: 'local', label: 'Mac', online: true }],
    labelOf: () => 'Mac',
    execute: vi.fn(async (_host, action) => (action === 'session.messages' ? { messages: [{ text: 'Diskte iki yüz gigabayt boş.' }] } : { projects: [{ label: 'Orman Feneri' }] })),
    getJson: vi.fn(async () => ({ sessions: [] })),
    replyPermission: vi.fn(async () => {}),
    replyForm: vi.fn(async () => {}),
    cancelForm: vi.fn(async () => {}),
    interruptSession: vi.fn(async () => {}),
    subscribe: (_host, listener) => {
      hub = listener;
      return () => {};
    },
  };
  const conversationLog = createConversationLog({ dir: path.join(dir, 'log') });
  const jobs = createJobStore({ persistPath: path.join(dir, 'jobs.json') });
  const broker = createBroker({
    conversationLog,
    todayApprovals: createTodayApprovals({ file: todayFile ?? path.join(dir, 'today.json') }),
    isConversationGrantAllowed: () => grantAllowed,
    createGemini: () => {
      throw new Error('not used');
    },
    createFallback: () => voice,
    brain,
    talker,
    speechOut: { warm: async () => {} },
    jobs,
    hosts,
    manager: { summarize: async () => '' },
    settings: () => ({ silenceTimeoutSec: 90, voiceApprovable: [], criticalPatterns: [], hostLogos: {}, hostLabels: {}, knownNames }),
    getApiKey: () => null,
    honestyLogPath: path.join(dir, 'honesty.log'),
    auditLogPath: path.join(dir, 'audit.jsonl'),
    phoneQueueFile: path.join(dir, 'phone-queue.json'),
    logger: { info() {}, warn() {} },
    now: () => Date.now(),
  });
  cleanups.push(async () => {
    await broker.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const client = new Client();
  broker.attachClient(client);
  client.say({ type: 'hello', clientId: 'phone', platform: 'ios', capabilities, device });
  if (awake) {
    client.say({ type: 'wake' });
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('listening'));
  }
  const hear = async (id, text, extra = {}) => {
    const before = turns.length;
    client.say({ type: 'utterance', id, text, final: true, startedAgoMs: 800, ...extra });
    await vi.waitFor(() => expect(turns.length).toBe(before + 1));
    return turns.at(-1);
  };
  return { broker, client, voice, talker, hosts, brain, turns, hear, conversationLog, jobs, dir, emit: (event) => hub(event) };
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
    await vi.waitFor(() => expect(brain.sent).toEqual(['Mac diskindeki boş yeri ölç\nKullanıcının kendi sözü: "Diskte ne kadar yer var?"']));
    const meanwhile = await hear('u2', 'Bitti mi?');
    expect(meanwhile.snapshot).toContain('Arkada yapılan: Mac diskindeki boş yeri ölç');
    meanwhile.resolve({ status: 'done', text: '', handoff: null });
    emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
    await vi.waitFor(() => expect(voice.spoken).toContain('Diskte iki yüz gigabayt boş.'), { timeout: 3000 });
    expect((await hear('u3', 'Yeter mi?')).snapshot).toContain('SONUÇ');
  });

  it.each([
    ['says only what the brain wrote after its last tool', 'Boş yer 200 gigabayt.', 'Boş yer 200 gigabayt.'],
    ['says the whole reply when its live text did not arrive in full', 'gigabayt', 'Önce diske bakıyorum.Boş yer 200 gigabayt.'],
  ])('%s', async (_name, live, expected) => {
    const { hear, voice, brain, hosts, emit } = await setup();
    hosts.execute.mockImplementation(async (_host, action) =>
      action === 'session.messages' ? { messages: [{ text: 'Önce diske bakıyorum.Boş yer 200 gigabayt.' }] } : { projects: [] },
    );
    const event = (type, data = {}) => emit({ type, data: { sessionID: 'ses_b', ...data } });
    (await hear('u1', 'Diskte ne kadar yer var?')).resolve({ status: 'done', text: '', handoff: 'Boş yeri ölç' });
    await vi.waitFor(() => expect(brain.sent).toHaveLength(1));
    event('session.execution.started');
    event('session.text.delta', { delta: 'Önce diske bakıyorum.' });
    event('session.tool.called', { id: 't1', input: {} });
    event('session.text.delta', { delta: live });
    event('session.execution.succeeded');
    await vi.waitFor(() => expect(voice.spoken).toContain(expected), { timeout: 3000 });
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

  it('still starts the work when its announcement was cut by noise without words', async () => {
    const { hear, client, voice, brain } = await setup();
    silentVoice(voice);
    const first = await hear('u1', 'Loglara bak');
    first.onSentence('Loglara bakıyorum.');
    first.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(brain.sent).toEqual([]);
    client.say({ type: 'utterance', id: 'u2', final: true, text: '' });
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

    it('starts work with an acknowledgement when the sound was noise', async () => {
      const { hear, client, voice, brain } = await setup();
      const first = await hear('u1', 'Loglara bak');
      goOn(client);
      first.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
      await settle();
      expect(voice.spoken).toEqual([]);
      client.say({ type: 'utterance', id: 'u2', text: '', final: true });
      await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak']));
      expect(voice.spoken).toHaveLength(1);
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

  describe('without filler', () => {
    const done = { status: 'done', text: '', handoff: null };

    it('is silent until four seconds have passed, then says one short line', async () => {
      const { hear, voice } = await setup();
      vi.useFakeTimers(FAKE);
      const turn = await hear('u1', 'Loglara bak');
      await vi.advanceTimersByTimeAsync(3800);
      expect(voice.spoken).toEqual([]);
      await vi.advanceTimersByTimeAsync(400);
      expect(voice.spoken).toHaveLength(1);
      expect(ACK_LINES).toContain(voice.spoken[0]);
      turn.resolve({ status: 'slow' });
      await vi.advanceTimersByTimeAsync(5000);
      expect(voice.spoken).toHaveLength(1);
    });

    it('says no line once the answer is there, even while a cough holds it back', async () => {
      const { hear, client, voice } = await setup();
      vi.useFakeTimers(FAKE);
      const turn = await hear('u1', 'Selam');
      await vi.advanceTimersByTimeAsync(3800);
      client.say({ type: 'utterance', id: 'u2', text: 'şey', final: false });
      turn.onSentence('Selam.');
      turn.resolve({ ...done, text: 'Selam.' });
      await vi.advanceTimersByTimeAsync(300);
      client.say({ type: 'utterance', id: 'u2', text: '', final: true });
      await vi.advanceTimersByTimeAsync(5000);
      expect(voice.spoken).toEqual(['Selam.']);
    });

    it.each([
      ['the fast model announced', 'Loglara bakıyorum.'],
      ['nobody announced', null],
    ])('says only that it goes on while the brain does work %s, and stays awake for the result', async (_what, announcement) => {
      const { broker, hear, voice, brain, client, emit } = await setup();
      vi.useFakeTimers(FAKE);
      const turn = await hear('u1', 'Loglara bak');
      if (announcement) turn.onSentence(announcement);
      turn.resolve({ ...done, handoff: 'Loglara bak' });
      await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak']));
      emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
      emit({ type: 'session.tool.input.started', data: { sessionID: 'ses_b', id: 't1', name: 'Bash' } });
      emit({ type: 'session.tool.called', data: { sessionID: 'ses_b', id: 't1', input: { command: 'ls' } } });
      await vi.advanceTimersByTimeAsync(200000);
      expect(announcement ? [announcement] : ACK_LINES).toContain(voice.spoken[0]);
      expect(OWN_WORK_PHRASES.long).toContain(voice.spoken[1]);
      expect(voice.spoken.slice(2)).toEqual([]);
      expect(broker.state).toBe('thinking');
      emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
      await vi.waitFor(() => expect(voice.spoken.at(-1)).toBe('Diskte iki yüz gigabayt boş.'));
      await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('listening'));
    });

    it('still says that the brain failed', async () => {
      const { hear, voice, brain, emit } = await setup();
      (await hear('u1', 'Loglara bak')).resolve({ ...done, handoff: 'Loglara bak' });
      await vi.waitFor(() => expect(brain.sent).toHaveLength(1));
      emit({ type: 'session.execution.failed', data: { sessionID: 'ses_b', error: { message: 'boom' } } });
      await vi.waitFor(() => expect(voice.spoken.at(-1)).toContain('Beyin oturumu hata verdi'));
    });

    it('shows that it is thinking until the answer sounds', async () => {
      const { hear, client } = await setup();
      const states = () => client.of('state').map(({ state }) => state);
      const turn = await hear('u1', 'Selam');
      expect(states().at(-1)).toBe('thinking');
      turn.onSentence('Selam.');
      turn.resolve({ ...done, text: 'Selam.' });
      await vi.waitFor(() => expect(states().slice(-3)).toEqual(['thinking', 'speaking', 'listening']));
    });

    it('stops showing it when the user interrupts', async () => {
      const { hear, client } = await setup();
      await hear('u1', 'Selam');
      client.say({ type: 'interrupt' });
      expect(client.of('state').at(-1).state).toBe('listening');
    });
  });

  describe('sentences said back to back', () => {
    const shown = (client) => [...new Map(client.of('transcript').map((line) => [line.id, line.text])).values()].filter(Boolean);
    const both = (client) => {
      client.say({ type: 'utterance', id: 'u1', text: 'Bana bir masal', final: true });
      client.say({ type: 'utterance', id: 'u2', text: 'anlatır mısın?', final: true });
    };

    it.each([
      ['during the call', true],
      ['at the start of the call', false],
    ])('are one turn, one bubble and one line of history %s', async (_when, awake) => {
      const { client, turns, conversationLog } = await setup({ awake });
      both(client);
      await vi.waitFor(() => expect(turns.at(-1)?.text).toBe('Bana bir masal anlatır mısın?'));
      expect(shown(client)).toEqual(['Bana bir masal anlatır mısın?']);
      expect(conversationLog.readHistory().lines.map(({ text }) => text)).toEqual(['Bana bir masal anlatır mısın?']);
    });

    it('are one turn when the client comes back with them', async () => {
      const { broker, client, turns } = await setup();
      client.emit('close');
      const again = new Client();
      broker.attachClient(again);
      again.say({ type: 'hello', clientId: 'phone', platform: 'ios', capabilities: ['utterance'] });
      both(again);
      await vi.waitFor(() => expect(turns.at(-1)?.text).toBe('Bana bir masal anlatır mısın?'));
      again.say({ type: 'utterance', id: 'u1', text: 'Bana bir masal', final: true });
      expect(again.messages.at(-1)).toMatchObject({ type: 'transcript', id: 'said-u1', text: '', final: true });
    });

    it('are one turn after the filler line as well', async () => {
      const { hear, voice } = await setup();
      vi.useFakeTimers(FAKE);
      await hear('u1', 'Lens testlerini');
      await vi.advanceTimersByTimeAsync(4100);
      expect(voice.spoken).toHaveLength(1);
      expect((await hear('u2', 'tekrar çalıştır')).text).toBe('Lens testlerini tekrar çalıştır');
      await vi.advanceTimersByTimeAsync(5000);
      expect(voice.spoken).toHaveLength(1);
    });

    it('take work back that nobody announced and the brain has not begun', async () => {
      const { hear, brain, hosts, emit, voice } = await setup();
      (await hear('u1', 'Loglara bak')).resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
      await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak']));
      const second = await hear('u2', 'ama yalnız hatalara');
      expect(second.text).toBe('Loglara bak ama yalnız hatalara');
      await vi.waitFor(() => expect(hosts.interruptSession).toHaveBeenCalledWith('local', 'ses_b'));
      second.resolve({ status: 'done', text: '', handoff: 'Loglardaki hatalara bak' });
      await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak', 'Loglardaki hatalara bak\nKullanıcının kendi sözü: "Loglara bak ama yalnız hatalara"']));
      emit({ type: 'session.execution.interrupted', data: { sessionID: 'ses_b' } });
      emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
      emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
      await vi.waitFor(() => expect(voice.spoken.at(-1)).toBe('Diskte iki yüz gigabayt boş.'));
      expect(voice.spoken).toHaveLength(2);
      expect(ACK_LINES).toContain(voice.spoken[0]);
    });

    it('leave work alone that the brain has begun', async () => {
      const { hear, brain, hosts, emit } = await setup();
      (await hear('u1', 'Loglara bak')).resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
      await vi.waitFor(() => expect(brain.sent).toHaveLength(1));
      emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
      emit({ type: 'session.tool.called', data: { sessionID: 'ses_b', id: 't1', input: {} } });
      expect((await hear('u2', 'Hava nasıl?')).text).toBe('Hava nasıl?');
      expect(hosts.interruptSession).not.toHaveBeenCalled();
    });
  });

  it('opens the fast model as soon as the app connects', async () => {
    const { talker } = await setup({ awake: false });
    expect(talker.warm).toHaveBeenCalledOnce();
  });

  it('says nothing about a sentence once Vega sleeps', async () => {
    const { broker, hear, voice, talker, client } = await setup();
    vi.useFakeTimers(FAKE);
    await hear('u1', 'Loglara bak');
    client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(broker.state).toBe('asleep'));
    expect(talker.cancel).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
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

  const MAIL = { to: 'a@example.com', subject: 'Merhaba' };
  const emitGuarded = (env, id, action = 'mcp__mail__send_message', input = MAIL) =>
    env.emit({ type: 'permission.asked', data: { sessionID: 'ses_b', id, action, metadata: { guard: 'send-outside', input } } });
  const askGuarded = async (env, id = 'g-1', action, input) => {
    emitGuarded(env, id, action, input);
    await vi.waitFor(() => expect(env.client.of('pending').at(-1).item?.id).toBe(id));
    return env.client.of('pending').at(-1).item;
  };

  it('refuses a guarded call of a brain that works on after the call ended, and shows no card', async () => {
    const env = await setup();
    await env.hear('u1', 'Raporu gönder');
    env.emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
    env.brain.isBrain = () => false;
    env.client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(env.broker.state).toBe('asleep'));
    emitGuarded(env, 'g-1');
    await vi.waitFor(() => expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', 'g-1', 'reject'));
    expect(env.client.of('pending').filter(({ item }) => item)).toEqual([]);
  });

  it('shows a guarded call of the brain as a card and passes on the answer', async () => {
    const env = await setup();
    const item = await askGuarded(env);
    expect(item).toMatchObject({ jobId: 'vega', kind: 'permission', irreversible: true, title: 'Başkasına gönderilsin mi?' });
    expect(item.detail).toBe('Hesap: mail\nKime: a@example.com\nKonu: Merhaba\nİşlem: Mesaj gönderme');
    expect(item.fields).toContainEqual({ label: 'Kime', value: 'a@example.com' });
    expect(item.approvalType).toBeUndefined();
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    env.client.say({ type: 'approve', jobId: 'vega', itemId: 'g-1', decision: 'approve' });
    await vi.waitFor(() => expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', 'g-1', 'once'));
    expect(env.client.of('pending').at(-1).item).toBeNull();
    await askGuarded(env, 'g-2');
    env.client.say({ type: 'approve', jobId: 'vega', itemId: 'g-2', decision: 'reject' });
    await vi.waitFor(() => expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', 'g-2', 'reject'));
  });

  describe('the phone of the owner', () => {
    const PHONE = { capabilities: ['utterance', 'confirm', 'phone'], device: 'iPhone 17' };
    const REMINDER = { title: 'Süt', requested: true };
    const callOf = async (env, count = 1) => {
      await vi.waitFor(() => expect(env.client.of('phone.call')).toHaveLength(count));
      return env.client.of('phone.call').at(-1).call;
    };
    const askBrain = async (env, id, text) => {
      const turn = await env.hear(id, text);
      turn.resolve({ status: 'done', text: '', handoff: text });
      await vi.waitFor(() => expect(env.brain.sent.length).toBeGreaterThan(0));
      env.emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
    };

    it('does at once what the owner just asked for, and draws the card', async () => {
      const env = await setup(PHONE);
      expect(env.client.of('phone.cards')).toEqual([{ type: 'phone.cards', cards: [] }]);
      await askBrain(env, 'u1', 'Süt almayı hatırlat');
      const work = env.broker.phone.execute('reminders.add', REMINDER, { callId: 'c1' });
      const call = await callOf(env);
      expect(call).toMatchObject({ id: 'c1', action: 'reminders.add', parameters: { title: 'Süt' } });
      expect(call.describe).toBeUndefined();
      env.client.say({ type: 'phone.result', id: 'c1', ok: true, card: { title: 'Anımsatıcı eklendi', detail: 'Süt', undo: true } });
      expect((await work).status).toBe('done');
      expect(env.client.of('phone.card').at(-1).card).toMatchObject({ id: 'c1', state: 'done', undo: true });

      env.client.say({ type: 'phone.undo', id: 'c1' });
      expect(await callOf(env, 2)).toMatchObject({ id: 'undo-c1', action: 'undo' });
      env.client.say({ type: 'phone.result', id: 'undo-c1', ok: true });
      await vi.waitFor(() => expect(env.client.of('phone.card').at(-1).card.state).toBe('undone'));
    });

    it('asks in a turn that something else than the owner started', async () => {
      const env = await setup(PHONE);
      await askBrain(env, 'u1', 'Rapora bak');
      env.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
      env.emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
      const work = env.broker.phone.execute('reminders.add', REMINDER, { callId: 'c1' });
      expect((await callOf(env)).describe).toBe(true);
      env.client.say({ type: 'phone.result', id: 'c1', ok: true, card: { title: 'Anımsatıcı eklensin mi?', undo: true, fields: [{ label: 'Ne', value: 'Süt' }] } });
      await vi.waitFor(() => expect(env.client.of('pending').at(-1).item).toMatchObject({ id: 'phone-c1', jobId: 'vega', title: 'Anımsatıcı eklensin mi?', irreversible: true, undoable: true }));
      env.client.say({ type: 'approve', jobId: 'vega', itemId: 'phone-c1', decision: 'approve' });
      expect(await callOf(env, 2)).toMatchObject({ id: 'c1', approved: true });
      env.client.say({ type: 'phone.result', id: 'c1', ok: true, card: { title: 'Anımsatıcı eklendi' } });
      expect((await work).status).toBe('done');
    });

    it('gives a client without the capability none of it', async () => {
      const env = await setup();
      await expect(env.broker.phone.execute('reminders.list', {}, { callId: 'c1' })).rejects.toThrow('No phone');
      expect(env.client.messages.filter(({ type }) => type.startsWith('phone'))).toEqual([]);
    });
  });

  const replied = (env, id, decision) => vi.waitFor(() => expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', id, decision));
  const spokenNow = (env, id, text) => env.client.say({ type: 'utterance', id, text, final: true, startedAgoMs: 0 });

  it('answers a spoken yes with a request for the owner check, never with an approval', async () => {
    const env = await setup({ capabilities: ['utterance', 'confirm'] });
    await askGuarded(env);
    spokenNow(env, 'u1', 'onayla');
    await vi.waitFor(() => expect(env.client.of('approve.request')).toEqual([{ type: 'approve.request', itemId: 'g-1' }]));
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    expect(env.client.of('pending').at(-1).item.id).toBe('g-1');
    expect(env.talker.say).not.toHaveBeenCalled();
  });

  it('sends a client that cannot check the owner to the screen on a spoken yes', async () => {
    const env = await setup();
    await askGuarded(env);
    spokenNow(env, 'u1', 'evet');
    await vi.waitFor(() => expect(env.voice.spoken).toContain('Bunu ekrandan onaylaman gerekiyor.'));
    expect(env.client.of('approve.request')).toEqual([]);
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('takes a spoken no, but not one begun before the card came', async () => {
    const env = await setup();
    await askGuarded(env);
    await env.hear('u1', 'hayır', { startedAgoMs: 60000 });
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    spokenNow(env, 'u2', 'reddet');
    await replied(env, 'g-1', 'reject');
  });

  const approveToday = (env, id) => env.client.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve', scope: 'today', method: 'faceid' });

  it('asks no more today for the same work to the same person, and asks for anybody else', async () => {
    const env = await setup();
    expect((await askGuarded(env)).today).toEqual({ recipients: ['a@example.com'] });
    approveToday(env, 'g-1');
    await replied(env, 'g-1', 'once');
    emitGuarded(env, 'g-2', undefined, { ...MAIL, subject: 'Başka' });
    await replied(env, 'g-2', 'once');
    expect(env.client.of('pending').some(({ item }) => item?.id === 'g-2')).toBe(false);
    await askGuarded(env, 'g-3', undefined, { ...MAIL, to: 'b@example.com' });
    expect(env.hosts.replyPermission).toHaveBeenCalledTimes(2);
  });

  it('lets the same work that already waited through with it', async () => {
    const env = await setup();
    await askGuarded(env);
    emitGuarded(env, 'g-2');
    emitGuarded(env, 'g-3', undefined, { ...MAIL, to: 'b@example.com' });
    approveToday(env, 'g-1');
    await replied(env, 'g-2', 'once');
    expect(env.client.of('pending').at(-1).item.id).toBe('g-3');
    expect(env.hosts.replyPermission).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['an order', 'mcp__food__place_order', { restaurant: 'Deneme' }],
    ['a delete for good', 'mcp__mail__delete_thread', { thread_id: 't1' }],
  ])('refuses "today" for %s, whatever the client sends', async (_what, action, input) => {
    const env = await setup();
    expect((await askGuarded(env, 'g-1', action, input)).today).toBeUndefined();
    approveToday(env, 'g-1');
    env.client.say({ type: 'approve', jobId: 'vega', itemId: 'g-1', decision: 'approve', scope: 'always' });
    expect(env.client.of('error')).toHaveLength(2);
    expect(env.client.of('pending').at(-1).item.id).toBe('g-1');
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('neither offers nor takes "today" on an open network', async () => {
    const env = await setup({ grantAllowed: false });
    expect((await askGuarded(env)).today).toBeUndefined();
    approveToday(env, 'g-1');
    expect(env.client.of('error')).toHaveLength(1);
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('keeps the card for hours while the phone is locked, and shows it to the phone that comes back', async () => {
    const env = await setup();
    await askGuarded(env);
    vi.useFakeTimers(FAKE);
    env.client.emit('close');
    await vi.advanceTimersByTimeAsync(3 * 60 * 60 * 1000);
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    const again = new Client();
    env.broker.attachClient(again);
    again.say({ type: 'hello', clientId: 'phone', platform: 'ios', capabilities: ['utterance'] });
    expect(again.of('pending').at(-1).item.id).toBe('g-1');
    again.say({ type: 'approve', jobId: 'vega', itemId: 'g-1', decision: 'approve' });
    await vi.advanceTimersByTimeAsync(10);
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', 'g-1', 'once');
  });

  it('keeps the card through the quiet of an open call and refuses it after half a day', async () => {
    const env = await setup();
    vi.useFakeTimers(FAKE);
    emitGuarded(env, 'g-1');
    await vi.advanceTimersByTimeAsync(11 * 60 * 60 * 1000);
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(61 * 60 * 1000);
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', 'g-1', 'reject');
  });

  it('drops the card once the engine stopped waiting, and refuses it when the talk ends', async () => {
    const env = await setup();
    await askGuarded(env);
    env.emit({ type: 'permission.replied', data: { sessionID: 'ses_b', requestID: 'g-1' } });
    expect(env.client.of('pending').at(-1).item).toBeNull();
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    await askGuarded(env, 'g-2');
    env.client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', 'g-2', 'reject'));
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

describe('what is heard while handed-over work runs', () => {
  const ANSWER = 'Diskte iki yüz gigabayt boş.';
  const SOUND_AFTER_MS = 400;
  const handedOver = { status: 'done', text: '', handoff: 'Loglara bak' };
  const LINES_BETWEEN = [PHRASES, OWN_WORK_PHRASES].flatMap((phrases) => Object.values(phrases).flat());

  const start = async () => {
    const env = await setup();
    const heard = [];
    let timers = [];
    vi.useFakeTimers(FAKE);
    env.voice.speak = (text) => {
      env.voice.spoken.push(text);
      timers = [
        setTimeout(() => {
          heard.push({ text, at: Date.now() });
          env.voice.emit('outputTranscript', { text });
          env.voice.emit('audio', Buffer.alloc(2));
        }, SOUND_AFTER_MS),
        setTimeout(() => env.voice.emit('turnComplete'), SOUND_AFTER_MS + 1200),
      ];
    };
    env.voice.stopSpeaking = () => {
      timers.forEach(clearTimeout);
      env.voice.emit('interrupted');
    };
    const event = (type, data = {}) => env.emit({ type, data: { sessionID: 'ses_b', ...data } });
    let calls = 0;
    const tool = (name, input) => {
      calls += 1;
      event('session.step.started');
      event('session.tool.input.started', { id: `t${calls}`, name });
      event('session.tool.called', { id: `t${calls}`, input });
    };
    const work = async (id = 'u1', text = 'Loglara bak') => {
      const sent = env.brain.sent.length;
      (await env.hear(id, text)).resolve(handedOver);
      await vi.waitFor(() => expect(env.brain.sent).toHaveLength(sent + 1));
      event('session.execution.started');
    };
    const untilFileLine = async () => {
      for (let step = 0; step < 200 && !OWN_WORK_PHRASES.files.includes(env.voice.spoken.at(-1)); step += 1) await vi.advanceTimersByTimeAsync(100);
      expect(OWN_WORK_PHRASES.files).toContain(env.voice.spoken.at(-1));
    };
    const texts = () => heard.map(({ text }) => text);
    return { ...env, heard, texts, event, tool, work, untilFileLine, wait: (ms) => vi.advanceTimersByTimeAsync(ms) };
  };
  const readFile = ['Read', { file_path: '/w/a.js' }];
  const readLog = ['Read', { file_path: '/var/log/gate.log' }];
  const acks = (texts) => texts.filter((text) => ACK_LINES.includes(text));
  const promises = (texts) => texts.filter((text) => OWN_WORK_PHRASES.long.includes(text));
  const DURATION = /dakika|saat/;

  it('is one acknowledgement at once and one promise of the result, also when the first one was withdrawn unheard', async () => {
    const { hear, brain, heard, texts, event, tool, wait } = await start();
    await hear('u1', 'Lens testlerini');
    await wait(4000 + SOUND_AFTER_MS / 2);
    const second = await hear('u2', 'tekrar çalıştır');
    expect(heard).toEqual([]);
    await wait(1000);
    second.resolve(handedOver);
    const handedAt = Date.now();
    await vi.waitFor(() => expect(brain.sent).toHaveLength(1));
    event('session.execution.started');
    await wait(3000);
    expect(acks(texts())).toHaveLength(1);
    expect(heard[0].at - handedAt).toBeLessThan(1000);
    for (let second = 3; second < 90; second += 3) {
      tool(...(second < 55 ? readFile : readLog));
      await wait(3000);
    }
    event('session.execution.succeeded');
    await wait(3000);
    expect(texts().at(-1)).toBe(ANSWER);
    expect(acks(texts())).toHaveLength(1);
    expect(promises(texts())).toHaveLength(1);
    expect(texts().join(' ')).not.toMatch(DURATION);
  });

  it('has no acknowledgement after words of the fast model', async () => {
    const { hear, brain, texts, wait } = await start();
    const turn = await hear('u1', 'Loglara bak');
    turn.onSentence('Loglara bakıyorum.');
    turn.resolve(handedOver);
    await wait(5000);
    expect(brain.sent).toHaveLength(1);
    expect(texts()).toEqual(['Loglara bakıyorum.']);
  });

  it('has one acknowledgement when the sentence goes on after it was heard', async () => {
    const { hear, brain, texts, wait } = await start();
    await hear('u1', 'Lens testlerini');
    await wait(6000);
    expect(acks(texts())).toHaveLength(1);
    const second = await hear('u2', 'tekrar çalıştır');
    expect(second.text).toBe('Lens testlerini tekrar çalıştır');
    second.resolve(handedOver);
    await wait(5000);
    expect(brain.sent).toHaveLength(1);
    expect(texts()).toHaveLength(1);
  });

  it('has one acknowledgement when the work is handed over while it is still on its way', async () => {
    const { hear, texts, wait } = await start();
    const turn = await hear('u1', 'Loglara bak');
    await wait(4000 + SOUND_AFTER_MS / 2);
    turn.resolve(handedOver);
    await wait(5000);
    expect(texts()).toHaveLength(1);
  });

  it('is the acknowledgement and the answer for short work', async () => {
    const { work, tool, event, texts, wait } = await start();
    await work();
    tool(...readFile);
    await wait(7000);
    event('session.execution.succeeded');
    await wait(3000);
    expect(texts()).toEqual([expect.toSatisfy((text) => ACK_LINES.includes(text)), ANSWER]);
  });

  it.each([
    ['80 seconds', 80],
    ['20 minutes', 1200],
  ])('is one promise and then the answer for one single step of %s', async (_length, seconds) => {
    const { work, tool, event, texts, wait } = await start();
    await work();
    tool('Bash', { command: './yedek.sh' });
    await wait(seconds * 1000);
    event('session.execution.succeeded');
    await wait(3000);
    expect(texts()).toEqual([expect.toSatisfy((text) => ACK_LINES.includes(text)), expect.toSatisfy((text) => OWN_WORK_PHRASES.long.includes(text)), ANSWER]);
  });

  it('promises the result once more for the next work', async () => {
    const { work, tool, event, texts, wait } = await start();
    for (const id of ['u1', 'u2']) {
      await work(id);
      tool('Bash', { command: './yedek.sh' });
      await wait(90000);
      event('session.execution.succeeded');
      await wait(3000);
    }
    expect(promises(texts())).toHaveLength(2);
  });

  it('ends a line in between as soon as the user speaks, and does not say it again', async () => {
    const { work, client, tool, voice, untilFileLine, texts, wait } = await start();
    await work();
    tool(...readFile);
    await untilFileLine();
    const stop = vi.spyOn(voice, 'stopSpeaking');
    client.say({ type: 'utterance', id: 'u2', text: 'Dur', final: false });
    expect(stop).toHaveBeenCalledOnce();
    await wait(2000);
    expect(texts().filter((text) => OWN_WORK_PHRASES.files.includes(text))).toEqual([]);
  });

  it.each([
    ['the answer comes', 'session.execution.succeeded', [ANSWER]],
    ['the work is stopped', 'session.execution.interrupted', []],
  ])('has no line in between left over once %s', async (_when, ending, rest) => {
    const { work, tool, event, untilFileLine, texts, wait } = await start();
    await work();
    tool(...readFile);
    await untilFileLine();
    event(ending);
    await wait(60000);
    expect(texts().slice(1)).toEqual(rest);
  });

  it('has no line in between while a permission waits, and one promise of the result after it', async () => {
    const { work, client, event, texts, wait } = await start();
    await work();
    await wait(5000);
    event('permission.asked', { id: 'g-1', action: 'mcp__mail__send_message', metadata: { guard: 'send-outside', input: { to: 'a@example.com', subject: 'Merhaba' } } });
    const before = texts().length;
    await wait(60000);
    const asked = texts();
    expect(asked.filter((text) => LINES_BETWEEN.includes(text) || /sürüyor/.test(text))).toEqual([]);
    expect(asked.length - before).toBeLessThanOrEqual(1);
    client.say({ type: 'approve', jobId: 'vega', itemId: 'g-1', decision: 'approve' });
    await wait(120000);
    const after = texts().slice(asked.length);
    expect(after).toHaveLength(1);
    expect(promises(after)).toHaveLength(1);
  });

  it.each([
    ['before the nap', 40000, 0],
    ['after waking when the nap came first', 12000, 1],
  ])('promises the result once, %s, and has no line in between during hours of nap', async (_when, untilNap, afterWaking) => {
    const { work, client, tool, texts, wait } = await start();
    await work();
    tool('Bash', { command: './yedek.sh' });
    await wait(untilNap);
    client.say({ type: 'nap', on: true });
    await wait(3000);
    const before = texts().length;
    expect(texts().at(-1)).toMatch(/^Tamam, uyuyorum\./);
    await wait(3 * 60 * 60 * 1000);
    tool('Bash', { command: 'npm test' });
    await wait(60000);
    expect(texts()).toHaveLength(before);
    client.say({ type: 'nap', on: false });
    await wait(300000);
    const summaryAndPromise = texts().slice(before);
    expect(summaryAndPromise).toHaveLength(1 + afterWaking);
    expect(promises(summaryAndPromise)).toHaveLength(afterWaking);
    expect(promises(texts())).toHaveLength(1);
    expect(texts().join(' ')).not.toMatch(DURATION);
  });

  it('has nothing about work that was taken back or that the user silenced', async () => {
    const { work, hear, client, texts, wait } = await start();
    await work();
    (await hear('u2', 'boş ver')).resolve({ status: 'done', text: '', handoff: null });
    await wait(60000);
    expect(texts().filter((text) => !ACK_LINES.includes(text))).toEqual([]);
    await work('u3');
    client.say({ type: 'interrupt' });
    await wait(60000);
    expect(texts().filter((text) => !ACK_LINES.includes(text))).toEqual([]);
  });

  it('has the line for long work also for a task that waited for the one before it', async () => {
    const { work, tool, hear, event, texts, wait } = await start();
    await work();
    tool(...readFile);
    (await hear('u2', 'Raporu yaz')).resolve({ status: 'done', text: '', handoff: 'Raporu yaz' });
    await wait(3000);
    event('session.execution.succeeded');
    event('session.execution.started');
    await wait(30000);
    expect(texts().filter((text) => OWN_WORK_PHRASES.long.includes(text))).toHaveLength(1);
  });

  it('is nothing for a turn the brain began by itself', async () => {
    const { event, texts, wait } = await start();
    event('session.execution.started');
    await wait(60000);
    expect(texts()).toEqual([]);
  });
});

describe('a client that shows the work', () => {
  const WORK = { capabilities: ['utterance', 'work'] };
  const giveWork = async ({ hear, brain, emit }, id = 'u1', task = 'Testleri çalıştır') => {
    const sent = brain.sent.length;
    (await hear(id, task)).resolve({ status: 'done', text: '', handoff: task });
    await vi.waitFor(() => expect(brain.sent).toHaveLength(sent + 1));
    emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
  };
  const tool = (emit, id, name, input, sessionID = 'ses_b') => {
    emit({ type: 'session.tool.input.started', data: { sessionID, id, name } });
    emit({ type: 'session.tool.called', data: { sessionID, id, input } });
  };
  const child = { type: 'session.created', data: { sessionID: 'ses_child', info: { id: 'ses_child', parentID: 'ses_b', title: 'Alt iş', directory: '/w' } } };
  const lastCard = (client) => client.of('work.card').at(-1)?.card;

  it('sees handed over work with its steps in plain words, from start to end', async () => {
    const app = await setup(WORK);
    const { client, emit } = app;
    await giveWork(app);
    expect(lastCard(client)).toMatchObject({ title: 'Testleri çalıştır', status: 'running', steps: [] });
    tool(emit, 't1', 'Bash', { command: 'npm test -- --token=gizli123456' });
    expect(lastCard(client).steps).toMatchObject([{ status: 'running' }]);
    expect(JSON.stringify(client.of('work.card'))).not.toMatch(/npm|gizli/);
    emit({ type: 'session.tool.success', data: { sessionID: 'ses_b', id: 't1' } });
    emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
    expect(lastCard(client)).toMatchObject({ status: 'done', steps: [{ status: 'done' }] });
    expect(lastCard(client).endedAt).toBeGreaterThan(0);
  });

  it('sees a sub-session under the step list, waiting for a permission and stopped', async () => {
    const app = await setup(WORK);
    const { client, emit } = app;
    await giveWork(app);
    emit(child);
    tool(emit, 'c1', 'Read', { file_path: '/w/a.js' }, 'ses_child');
    expect(lastCard(client).steps).toMatchObject([{ text: 'Alt iş', status: 'running', steps: [{ status: 'running' }] }]);
    emit({ type: 'permission.asked', data: { sessionID: 'ses_child', id: 'per_1', action: 'Bash', metadata: { input: { command: 'ls' } } } });
    expect(lastCard(client)).toMatchObject({ status: 'waiting', steps: [{ status: 'waiting' }] });
    emit({ type: 'session.execution.interrupted', data: { sessionID: 'ses_child' } });
    expect(lastCard(client).steps).toMatchObject([{ status: 'stopped' }]);
  });

  it('sees failed work as failed and work taken back not at all', async () => {
    const app = await setup(WORK);
    const { client, emit } = app;
    await giveWork(app);
    emit({ type: 'session.execution.failed', data: { sessionID: 'ses_b', error: { message: 'boom' } } });
    expect(lastCard(client).status).toBe('error');
    const { id } = lastCard(client);
    await giveWork(app, 'u2', 'Raporu yaz');
    const second = lastCard(client).id;
    expect(second).not.toBe(id);
    (await app.hear('u3', 'ama kısa olsun')).resolve({ status: 'done', text: '', handoff: null });
    expect(client.of('work.card').map((message) => message.card).filter((card) => card.id === second).at(-1).status).toBe('withdrawn');
  });

  it('gets all cards again on a new connection and follows work after the call ended', async () => {
    const app = await setup(WORK);
    const { broker, brain, client, emit } = app;
    await giveWork(app);
    brain.isBrain = () => false;
    client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('asleep'));
    tool(emit, 't1', 'Bash', { command: 'npm test' });
    const again = new Client();
    broker.attachClient(again);
    again.say({ type: 'hello', clientId: 'phone', platform: 'ios', ...WORK });
    expect(again.of('work').at(-1).cards).toMatchObject([{ status: 'running', steps: [{ status: 'running' }] }]);
    emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
    expect(lastCard(again).status).toBe('done');
  });

  it('gets the sessions of every machine, and their changes', async () => {
    const { client, hosts, emit } = await setup(WORK);
    await vi.waitFor(() => expect(client.of('sessions').at(-1)?.hosts).toEqual([{ id: 'local', label: 'Mac', logo: 'default', online: true, sessions: [] }]));
    hosts.getJson.mockResolvedValue({ sessions: [{ id: 'ses_x', title: 'Site', state: 'running', updatedAt: Date.now() }, { id: 'ses_t', title: 'Hızlı', state: 'running', updatedAt: Date.now() }] });
    tool(emit, 'x1', 'Bash', { command: 'npm test' }, 'ses_x');
    await vi.waitFor(() => expect(client.of('sessions').at(-1).hosts[0].sessions).toMatchObject([{ id: 'ses_x', status: 'running', step: expect.any(String) }]), { timeout: 4000 });
  });

  it('is left with no cards when the history is cleared', async () => {
    const app = await setup(WORK);
    await giveWork(app);
    await app.broker.clearHistory();
    expect(app.client.of('work').at(-1).cards).toEqual([]);
    expect(app.conversationLog.readHistory().work).toEqual([]);
  });

  it('is the only one told', async () => {
    const app = await setup();
    await giveWork(app);
    tool(app.emit, 't1', 'Bash', { command: 'npm test' });
    expect(app.client.messages.filter(({ type }) => ['work', 'work.card', 'sessions'].includes(type))).toEqual([]);
  });
});

describe('the first sound of a line, long before its end', () => {
  /** One piece of sound, and then a stream that stays open. */
  const endlessGoogleSpeech = (lines) => async (_url, { body }) => {
    lines.push(JSON.parse(body).contents[0].parts[0].text);
    const event = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/l16; rate=24000', data: Buffer.alloc(4800, 2).toString('base64') } }] } }] };
    return new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\r\n\r\n`)) }));
  };

  const start = async (dialogue) => {
    const fake = await startFakeVoiceServices({ dialogue });
    const googleLines = [];
    const voice = createVegaVoice({
      settings: () => ({ geminiEndpoint: 'vertex', vertexProject: 'p', sttPrimary: 'gemini-3.5-flash', sttFallback: 'text', elevenVoice: 'voiceOne1' }),
      elevenLabsKey: () => 'eleven-secret',
      googleKey: () => 'google-secret',
      names: () => [],
      speakLocally: async () => Buffer.alloc(960, 3),
      elevenLabsUrl: fake.url,
      googleUrl: fake.googleUrl,
      onChange: () => {},
      fetchImpl: endlessGoogleSpeech(googleLines),
      logger: { info() {}, warn() {} },
    });
    const env = await setup({ createVoice: () => voice.createSession() });
    cleanups.push(async () => {
      voice.close();
      await fake.close();
    });
    return { ...env, googleLines, elevenLines: () => fake.seen.dialogue.flatMap(({ lines }) => lines) };
  };

  it.each([
    ['ElevenLabs', { slow: true }, []],
    ['Google, after ElevenLabs refused the line', { refuse: { status: 401, body: '{"detail":{"status":"quota_exceeded"}}' } }, ['Loglara bakıyorum.']],
    ['Google, after ElevenLabs stayed silent', { mute: true }, ['Loglara bakıyorum.']],
  ])('counts as heard with %s: the work starts and no acknowledgement follows', async (_voice, dialogue, google) => {
    const { hear, brain, googleLines, elevenLines } = await start(dialogue);
    const turn = await hear('u1', 'Loglara bak');
    turn.onSentence('Loglara bakıyorum.');
    turn.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
    await vi.waitFor(() => expect(brain.sent).toEqual(['Loglara bak']), { timeout: 3500 });
    await new Promise((resolve) => setTimeout(resolve, 4500));
    expect(googleLines).toEqual(google);
    expect(elevenLines()).toEqual(google.length > 0 && dialogue.refuse ? [] : ['Loglara bakıyorum.']);
  }, 12_000);

  it('starts no work while neither voice has made a sound', async () => {
    const { hear, brain } = await start({ mute: true });
    const turn = await hear('u1', 'Loglara bak');
    turn.onSentence('Loglara bakıyorum.');
    turn.resolve({ status: 'done', text: '', handoff: 'Loglara bak' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(brain.sent).toEqual([]);
  });
});

describe('a question Vega asks', () => {
  const APP = ['utterance', 'questions'];
  const QUESTION = { text: 'Taslağı açayım mı?', detail: 'Henüz cevap gelmemiş.', options: [{ value: 'Evet', label: 'Evet' }, { value: 'Hayır', label: 'Hayır' }], multiple: false };
  const ASKED = 'Baktım. <soru>Taslağı açayım mı?\nHenüz cevap gelmemiş.\n- Evet\n- Hayır\n</soru>';

  const card = (client) => client.of('question').at(-1)?.item ?? null;
  const lines = (client, role) => client.of('transcript').filter((line) => line.role === role && line.final);
  const tap = (client, item, value) => client.say({ type: 'answer', jobId: item.jobId, itemId: item.id, answer: String(value), answers: { [item.questions[0].key]: value } });

  const brainSays = (env, text) => {
    env.hosts.execute.mockImplementation(async (_host, action) => (action === 'session.messages' ? { messages: [{ text }] } : { projects: [] }));
    env.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_b' } });
  };

  const askedByBrain = async (options) => {
    const env = await setup({ capabilities: APP, ...options });
    brainSays(env, ASKED);
    await vi.waitFor(() => expect(card(env.client)).not.toBeNull());
    return { ...env, item: card(env.client) };
  };

  const askedByTalker = async () => {
    const env = await setup({ capabilities: APP });
    const turn = await env.hear('u1', 'Rapor hazırla');
    turn.onSentence('Hangi gün için?', { asks: true });
    turn.resolve({ status: 'done', text: 'Hangi gün için?', handoff: null, question: { text: 'Hangi gün için?', detail: '', options: [], multiple: false } });
    await vi.waitFor(() => expect(card(env.client)).not.toBeNull());
    return { ...env, item: card(env.client) };
  };

  it('from the brain is a card, said once, and its line names the card', async () => {
    const { client, voice, item } = await askedByBrain();
    expect(item).toMatchObject({ jobId: 'vega', kind: 'form', title: QUESTION.text, detail: QUESTION.detail });
    expect(item.questions).toEqual([{ key: 'answer', text: QUESTION.text, options: QUESTION.options, multiple: false, custom: true }]);
    await vi.waitFor(() => expect(lines(client, 'vega').at(-1)).toMatchObject({ text: QUESTION.text, asks: item.id }));
    expect(voice.spoken.filter((text) => text.includes(QUESTION.text))).toHaveLength(1);
  });

  it('that ends an answer without asking for one makes no card', async () => {
    const env = await setup({ capabilities: APP });
    brainSays(env, 'Bitti. Başka bir şey var mı?');
    await vi.waitFor(() => expect(env.voice.spoken.join(' ')).toContain('Başka bir şey'));
    expect(card(env.client)).toBeNull();
  });

  it('is only a line for an app that does not know cards', async () => {
    const env = await setup();
    brainSays(env, ASKED);
    await vi.waitFor(() => expect(env.voice.spoken).toContain(QUESTION.text));
    expect(env.client.of('question')).toEqual([]);
    expect(env.voice.spoken.join(' ')).not.toContain('Hayır');
  });

  it('is answered with a tap, in the words of the user, to the brain', async () => {
    const { client, brain, item } = await askedByBrain();
    tap(client, item, 'Evet');
    await vi.waitFor(() => expect(brain.sent.join('\n')).toContain('"Taslağı açayım mı?" sorusuna cevabım: Evet'));
    expect(card(client)).toBeNull();
    expect(lines(client, 'user').at(-1)).toMatchObject({ text: 'Evet', reply: { id: item.id, questions: [{ question: QUESTION.text, answer: 'Evet' }] } });
    tap(client, item, 'Hayır');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lines(client, 'user')).toHaveLength(1);
  });

  it('is answered while it is read, and Vega falls silent', async () => {
    const { client, voice, item } = await askedByBrain({ createVoice: () => Object.assign(new Voice(), { speak(text) { this.spoken.push(text); this.emit('outputTranscript', { text }); } }) });
    const stopped = voice.stopped;
    tap(client, item, 'Hayır');
    await vi.waitFor(() => expect(card(client)).toBeNull());
    expect(voice.stopped).toBeGreaterThan(stopped);
    expect(lines(client, 'vega').filter(({ asks }) => asks === item.id)).toHaveLength(1);
  });

  it('never lets a tap approve what waits for permission', async () => {
    const env = await askedByBrain();
    env.emit({ type: 'permission.asked', data: { sessionID: 'ses_b', id: 'g-1', action: 'mcp__mail__send_message', metadata: { guard: 'send-outside', input: { to: 'a@example.com', subject: 'Merhaba' } } } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    tap(env.client, env.item, 'Evet');
    await vi.waitFor(() => expect(lines(env.client, 'user')).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(env.hosts.replyPermission.mock.calls.filter((call) => call.includes('once') || call.includes('always'))).toEqual([]);
  });

  it('is answered by voice', async () => {
    const { client, brain, item } = await askedByBrain();
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('listening'));
    client.say({ type: 'utterance', id: 'u5', text: 'evet', final: true, startedAgoMs: 0 });
    await vi.waitFor(() => expect(brain.sent.join('\n')).toContain('sorusuna cevabım: Evet'));
    expect(card(client)).toBeNull();
    expect(lines(client, 'user').at(-1).reply.id).toBe(item.id);
  });

  it('goes when the talk moves on', async () => {
    const { client, hear } = await askedByBrain();
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('listening'));
    await hear('u6', 'Hava nasıl olacak?', { startedAgoMs: 0 });
    expect(card(client)).toBeNull();
    expect(lines(client, 'user').at(-1).reply).toBeUndefined();
  });

  const WORK = { started: 'session.execution.started', succeeded: 'session.execution.succeeded' };

  /** The photo and the sentence of 29 December: the second waited in the brain while the first was answered with a question. */
  const askedWhileWordsWait = async (options) => {
    const env = await setup({ capabilities: APP, ...options });
    const brainWork = (type) => env.emit({ type: WORK[type], data: { sessionID: 'ses_b' } });
    (await env.hear('u1', 'Şu fotoğrafa bak')).resolve({ status: 'slow' });
    await vi.waitFor(() => expect(env.brain.sent).toHaveLength(1));
    brainWork('started');
    // Work seen under way is not taken back by the next sentence, which waits behind it.
    env.emit({ type: 'session.tool.called', data: { sessionID: 'ses_b', id: 't1', input: {} } });
    (await env.hear('u2', 'Taslağı aç')).resolve({ status: 'slow' });
    await vi.waitFor(() => expect(env.brain.sent).toHaveLength(2));
    brainSays(env, ASKED);
    await vi.waitFor(() => expect(card(env.client)).not.toBeNull());
    return { ...env, brainWork, item: card(env.client) };
  };

  it('goes when the sentence that already waited is answered', async () => {
    const env = await askedWhileWordsWait();
    await vi.waitFor(() => expect(env.voice.spoken).toContain(QUESTION.text));
    env.brainWork('started');
    expect(card(env.client)).toEqual(env.item);
    brainSays(env, 'Taslağı açtım.');
    await vi.waitFor(() => expect(env.voice.spoken).toContain('Taslağı açtım.'));
    expect(card(env.client)).toBeNull();
    const again = new Client();
    env.broker.attachClient(again);
    again.say({ type: 'hello', clientId: 'again', platform: 'ios', capabilities: APP });
    await vi.waitFor(() => expect(again.of('question')).toHaveLength(1));
    expect(card(again)).toBeNull();
  });

  it('is not read out any more, only written, when that answer comes before it was said', async () => {
    const env = await askedWhileWordsWait({ createVoice: () => Object.assign(new Voice(), { speak(text) { this.spoken.push(text); } }) });
    env.brainWork('started');
    brainSays(env, 'Taslağı açtım.');
    await vi.waitFor(() => expect(card(env.client)).toBeNull());
    expect(env.voice.spoken).not.toContain(QUESTION.text);
    expect(lines(env.client, 'vega').filter(({ asks }) => asks === env.item.id)).toHaveLength(1);
  });

  it('makes room for the question of that answer', async () => {
    const env = await askedWhileWordsWait();
    env.brainWork('started');
    brainSays(env, 'Açtım. <soru>Göndereyim mi?\n- Evet\n- Hayır\n</soru>');
    await vi.waitFor(() => expect(card(env.client)?.title).toBe('Göndereyim mi?'));
  });

  it('stays when the sentence that waited could not be answered', async () => {
    const env = await askedWhileWordsWait();
    env.brainWork('started');
    env.emit({ type: 'session.execution.failed', data: { sessionID: 'ses_b', error: { message: 'boom' } } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(card(env.client)).toEqual(env.item);
  });

  it('stays when a sub-session brings its result back and no sentence waited', async () => {
    const env = await askedByBrain();
    env.emit({ type: WORK.started, data: { sessionID: 'ses_b' } });
    brainSays(env, 'Alt oturum bitti.');
    await vi.waitFor(() => expect(env.voice.spoken).toContain('Alt oturum bitti.'));
    expect(card(env.client)).toEqual(env.item);
  });

  it('from the fast model is answered by the fast model', async () => {
    const { client, turns, item, brain } = await askedByTalker();
    expect(item.questions[0].options).toEqual([]);
    tap(client, item, 'Cuma');
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].text).toContain('"Hangi gün için?" sorusuna cevabım: Cuma');
    expect(brain.sent).toEqual([]);
  });

  it('takes its request along when the answer goes to the brain', async () => {
    const { client, hear, brain } = await askedByTalker();
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('listening'));
    (await hear('u2', 'Cuma', { startedAgoMs: 0 })).resolve({ status: 'slow' });
    await vi.waitFor(() => expect(brain.sent).toEqual(['[Bundan önce kullanıcı "Rapor hazırla" dedi, sen "Hangi gün için?" diye sordun.]\nCuma']));
  });

  it('takes its request along when it is answered with a tap', async () => {
    const { client, turns, item, brain } = await askedByTalker();
    tap(client, item, 'Cuma');
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    turns[1].resolve({ status: 'slow' });
    await vi.waitFor(() => expect(brain.sent.join()).toContain('"Rapor hazırla" dedi'));
  });

  it('comes back when the app opens again and after a restart', async () => {
    const { broker, item, dir } = await askedByBrain();
    const again = new Client();
    broker.attachClient(again);
    again.say({ type: 'hello', clientId: 'again', platform: 'ios', capabilities: APP });
    await vi.waitFor(() => expect(card(again)?.id).toBe(item.id));
    const restarted = await setup({ capabilities: APP, dir, awake: false });
    await vi.waitFor(() => expect(card(restarted.client)).toEqual(item));
  });

  it('refuses an empty answer and keeps the card', async () => {
    const { client, item } = await askedByBrain();
    tap(client, item, ' ');
    await vi.waitFor(() => expect(client.of('error').at(-1)).toMatchObject({ itemId: item.id, message: 'Cevap boş.' }));
    expect(card(client)).toEqual(item);
  });

  const FIELDS = [
    { key: 'color', type: 'string', title: 'Renk', description: 'Hangi renk?', required: true, custom: true, options: [{ value: 'red', label: 'Kırmızı' }, { value: 'blue', label: 'Mavi' }] },
    { key: 'pages', type: 'multiselect', title: 'Sayfalar', options: [{ value: 'home', label: 'Ana sayfa' }, { value: 'about', label: 'Hakkında' }] },
  ];

  const askedByJob = async (fields) => {
    const env = await setup({ capabilities: APP });
    const job = env.jobs.add({ hostId: 'local', hostLabel: 'Mac', sessionId: 'ses_job', title: 'Site', directory: '/tmp' });
    env.emit({ type: 'form.created', data: { form: { id: 'f-1', sessionID: 'ses_job', title: '', fields } } });
    await vi.waitFor(() => expect(env.client.of('pending').at(-1)?.item?.id).toBe('f-1'));
    return { ...env, job, item: env.client.of('pending').at(-1).item };
  };

  it('of a job reaches the app with its options and takes several answers', async () => {
    const { client, hosts, job, item } = await askedByJob(FIELDS);
    expect(item.questions.map(({ options, multiple }) => [options.length, multiple])).toEqual([[2, false], [2, true]]);
    client.say({ type: 'answer', jobId: job.id, itemId: 'f-1', answer: 'Mavi', answers: { color: 'blue', pages: ['home', 'about'] } });
    await vi.waitFor(() => expect(hosts.replyForm).toHaveBeenCalledWith('local', 'ses_job', 'f-1', { color: 'blue', pages: ['home', 'about'] }, { app: 'mobile', os: 'ios' }));
    await vi.waitFor(() => expect(lines(client, 'user').at(-1).reply).toEqual({ id: 'f-1', questions: [{ question: 'Hangi renk?', answer: 'Mavi' }, { question: 'Sayfalar', answer: 'Ana sayfa, Hakkında' }] }));
  });

  it('of a job is answered by an app that came back and said nothing yet', async () => {
    const { broker, client, hosts, job } = await askedByJob(FIELDS.slice(0, 1));
    client.emit('close');
    const again = new Client();
    broker.attachClient(again);
    again.say({ type: 'hello', clientId: 'again', platform: 'ios', capabilities: APP });
    again.say({ type: 'answer', jobId: job.id, itemId: 'f-1', answer: 'Mavi', answers: { color: 'blue' } });
    await vi.waitFor(() => expect(hosts.replyForm).toHaveBeenCalledWith('local', 'ses_job', 'f-1', { color: 'blue' }, { app: 'mobile', os: 'ios' }));
  });

  it('of a job takes an option said aloud', async () => {
    const { client, hosts, voice } = await askedByJob(FIELDS.slice(0, 1));
    await vi.waitFor(() => expect(voice.spoken.join(' ')).toContain('Hangi renk?'));
    await vi.waitFor(() => expect(client.of('state').slice(-2).map(({ state }) => state)).toEqual(['speaking', 'listening']));
    client.say({ type: 'utterance', id: 'u7', text: 'mavi', final: true, startedAgoMs: 0 });
    await vi.waitFor(() => expect(hosts.replyForm).toHaveBeenCalledWith('local', 'ses_job', 'f-1', { color: 'blue' }, undefined));
  });

  it('asked by the brain with a form goes back to that form', async () => {
    const env = await setup({ capabilities: APP });
    env.emit({ type: 'form.created', data: { form: { id: 'f-2', sessionID: 'ses_b', title: '', fields: FIELDS.slice(0, 1) } } });
    await vi.waitFor(() => expect(card(env.client)?.questions).toHaveLength(1));
    env.client.say({ type: 'answer', jobId: 'vega', itemId: card(env.client).id, answer: 'red', answers: { color: 'red' } });
    await vi.waitFor(() => expect(env.hosts.replyForm).toHaveBeenCalledWith('local', 'ses_b', 'f-2', { color: 'red' }));
    expect(card(env.client)).toBeNull();
  });

  const askedWithForm = async (fields = FIELDS.slice(0, 1), options = {}) => {
    const env = await setup({ capabilities: APP, ...options });
    (await env.hear('u1', 'Şıkları olan bir soru sor.')).resolve({ status: 'slow' });
    await vi.waitFor(() => expect(env.brain.sent).toHaveLength(1));
    env.emit({ type: 'session.execution.started', data: { sessionID: 'ses_b' } });
    env.emit({ type: 'form.created', data: { form: { id: 'f-2', sessionID: 'ses_b', title: '', fields } } });
    return env;
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  it('of a brain that waits on its form makes Vega listen, not say that the work goes on', async () => {
    const env = await askedWithForm();
    await vi.waitFor(() => expect(env.client.of('state').at(-1).state).toBe('listening'));
    const said = env.voice.spoken.length;
    await wait(1200);
    expect(env.voice.spoken.slice(said)).toEqual([]);
    expect(env.client.of('state').at(-1).state).toBe('listening');
    tap(env.client, card(env.client), 'red');
    await vi.waitFor(() => expect(env.hosts.replyForm).toHaveBeenCalledWith('local', 'ses_b', 'f-2', { color: 'red' }));
    env.emit({ type: 'form.replied', data: { id: 'f-2', sessionID: 'ses_b' } });
    await vi.waitFor(() => expect(env.client.of('state').at(-1).state).toBe('thinking'));
    expect(env.hosts.interruptSession).not.toHaveBeenCalled();
    expect(env.brain.sent).toHaveLength(1);
  });

  it('of a brain that waits on its form lets the brain go when the call ends, and stays', async () => {
    const env = await askedWithForm();
    await vi.waitFor(() => expect(card(env.client)).not.toBeNull());
    const { id } = card(env.client);
    env.client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(env.hosts.interruptSession).toHaveBeenCalledWith('local', 'ses_b'));
    expect(card(env.client).id).toBe(id);
    tap(env.client, card(env.client), 'blue');
    await vi.waitFor(() => expect(env.brain.sent.at(-1)).toBe('"Hangi renk?" sorusuna cevabım: Mavi'));
    expect(env.hosts.replyForm).not.toHaveBeenCalled();
  });

  it('of a brain nobody talks to any more does not hold it', async () => {
    const env = await setup({ capabilities: APP });
    env.client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(env.client.of('state').at(-1).state).toBe('asleep'));
    env.emit({ type: 'form.created', data: { form: { id: 'f-2', sessionID: 'ses_b', title: '', fields: FIELDS } } });
    await vi.waitFor(() => expect(env.hosts.interruptSession).toHaveBeenCalledWith('local', 'ses_b'));
    expect(card(env.client).questions).toHaveLength(2);
  });

  it('with several parts takes a spoken answer as a new turn', async () => {
    const env = await askedWithForm(FIELDS);
    await vi.waitFor(() => expect(env.client.of('state').at(-1).state).toBe('listening'));
    env.client.say({ type: 'utterance', id: 'u8', text: 'Kırmızı, ana sayfa', final: true, startedAgoMs: 0 });
    await vi.waitFor(() => expect(env.brain.sent.at(-1)).toBe('"Hangi renk? Sayfalar" sorusuna cevabım: Kırmızı, ana sayfa'));
    expect(env.hosts.interruptSession).toHaveBeenCalledTimes(1);
    expect(card(env.client)).toBeNull();
  });

  const inPanel = (env, { forms = [], permissions = [] }) => {
    env.hosts.has = (id) => id === 'local';
    env.hosts.getJson.mockImplementation(async (_host, route) => {
      if (route.startsWith('/api/form')) return { data: forms };
      if (route.startsWith('/api/permission')) return { data: permissions };
      return { sessions: ['ses_b', 'ses_job', 'ses_x'].map((id) => ({ id, title: id, directory: '/tmp', state: 'waiting-input', updatedAt: Date.now() })) };
    });
    env.hosts.replyForm.mockImplementation(async () => void forms.splice(0));
    env.hosts.replyPermission.mockImplementation(async () => void permissions.splice(0));
  };
  const panel = async (env, message) => {
    const before = env.client.of('session').length;
    env.client.say({ hostId: 'local', ...message });
    await vi.waitFor(() => expect(env.client.of('session')).toHaveLength(before + 1));
    return env.client.of('session').at(-1);
  };
  const deleting = { id: 'p-1', sessionID: 'ses_x', action: 'Bash', resources: ['rm -rf dist'], metadata: { input: { command: 'rm -rf dist' } }, message: 'Bash wants to run' };

  it('is answered from the session list as from its own card', async () => {
    const env = await askedWithForm();
    await vi.waitFor(() => expect(card(env.client)).not.toBeNull());
    inPanel(env, { forms: [{ id: 'f-2', sessionID: 'ses_b', title: '', fields: FIELDS.slice(0, 1) }] });
    env.hosts.execute.mockResolvedValue({ messages: [{ text: 'Rengi karttan seç.\n\n<ekran>\n| Renk |\n</ekran>' }, { text: '<ekran>Liste</ekran>' }] });
    expect(await panel(env, { type: 'session.open', sessionId: 'ses_b' })).toMatchObject({ hostLabel: 'Mac', status: 'waiting', lines: ['Rengi karttan seç.', 'Liste'], pending: { id: 'f-2', jobId: 'vega', kind: 'form', questions: [{ key: 'color' }] } });
    expect(await panel(env, { type: 'session.reply', sessionId: 'ses_b', itemId: 'f-2', answers: { color: 'red' } })).toMatchObject({ pending: null, answer: { result: 'sent' } });
    expect(env.hosts.replyForm).toHaveBeenCalledExactlyOnceWith('local', 'ses_b', 'f-2', { color: 'red' });
    expect(card(env.client)).toBeNull();
    expect(lines(env.client, 'user').at(-1).text).toBe('Kırmızı');
    expect(env.brain.sent).toHaveLength(1);
  });

  it('is written to and stopped as a chat of its own, and never reaches the brain', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, {});
    const summary = env.hosts.getJson.getMockImplementation();
    const records = [{ id: 'msg_1', type: 'user', time: { created: 1 }, text: 'Başla' }];
    env.hosts.getJson.mockImplementation(async (host, route) => (route.includes('/message?') ? { data: records.toReversed(), cursor: { next: null } } : summary(host, route)));
    env.hosts.promptSession = vi.fn(async (_host, _session, { id, text }) => void records.push({ id, type: 'user', time: { created: 2 }, text }));
    const place = { hostId: 'local', sessionId: 'ses_x' };
    expect(env.client.of('state').at(-1).sessions).toBe(true);
    env.client.say({ type: 'session.watch', ...place });
    await vi.waitFor(() => expect(env.client.of('session').at(-1).messages).toHaveLength(1));
    env.client.say({ type: 'session.send', ...place, messageId: 'msg_a', text: 'Devam et' });
    await vi.waitFor(() => expect(env.client.of('session.done').at(-1)).toMatchObject({ action: 'send', messageId: 'msg_a', ok: true }));
    expect(env.hosts.promptSession.mock.lastCall[2].device).toMatchObject({ app: expect.any(String) });
    records.push({ id: 'msg_b', type: 'assistant', time: { created: 3, completed: 4 }, content: [{ type: 'text', text: 'Rapor.\n\n<ekran>\n| a |\n</ekran>' }] });
    env.emit({ type: 'session.execution.succeeded', data: { sessionID: 'ses_x' } });
    await vi.waitFor(() => expect(env.client.of('session').at(-1).messages.at(-1)).toMatchObject({ role: 'assistant', parts: [{ type: 'text', text: 'Rapor.\n\n| a |' }] }));
    env.client.say({ type: 'session.stop', ...place });
    await vi.waitFor(() => expect(env.hosts.interruptSession).toHaveBeenCalledWith('local', 'ses_x'));
    expect(env.brain.sent).toEqual([]);
  });

  it('has its choices and waiting messages told to a client that asks for them, and changed by it', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, {});
    const summary = env.hosts.getJson.getMockImplementation();
    const session = { id: 'ses_x', engine: 'claude', model: { providerID: 'claude', id: 'haiku' }, permissionMode: 'manual', directory: '/tmp' };
    const items = [];
    const permissionModes = [{ id: 'manual', tier: 'ask' }, { id: 'auto', tier: 'auto' }, { id: 'bypassPermissions', tier: 'full', dangerous: true }];
    env.hosts.getJson.mockImplementation(async (host, route) => {
      if (route === '/api/engines/controls') return { data: [{ engine: 'claude', providerID: 'claude', permissionModes }] };
      if (route === '/api/session/active') return { data: { ses_x: { type: 'running' } } };
      if (route.includes('/message/')) throw new Error('none');
      return route.includes('/message?') ? { data: [], cursor: { next: null } } : summary(host, route);
    });
    Object.assign(env.hosts, {
      readSession: vi.fn(async () => ({ ...session })),
      patchSession: vi.fn(async (_host, _id, { permissionMode }) => void Object.assign(session, { permissionMode })),
      readQueue: vi.fn(async () => ({ items: [...items], sendingId: null })),
      queueMessage: vi.fn(async (_host, _id, _directory, item) => void items.push({ id: 'q-1', ...item })),
      unqueueMessage: vi.fn(async () => void items.splice(0)),
    });
    const place = { hostId: 'local', sessionId: 'ses_x' };
    const composer = () => env.client.of('session.composer').at(-1);
    const done = () => env.client.of('session.done').at(-1);
    expect(env.client.of('state').at(-1).sessionComposer).toBe(true);
    env.client.say({ type: 'session.watch', ...place, composer: true });
    await vi.waitFor(() => expect(composer()).toMatchObject({ mode: { id: 'manual' }, queue: [] }));

    env.client.say({ type: 'session.choose', ...place, messageId: 'm1', permissionMode: 'bypassPermissions' });
    await vi.waitFor(() => expect(done()).toMatchObject({ action: 'choose', messageId: 'm1', ok: false, message: expect.stringContaining('Face ID') }));
    expect(session.permissionMode).toBe('manual');
    env.client.say({ type: 'session.choose', ...place, messageId: 'm2', permissionMode: 'auto' });
    await vi.waitFor(() => expect(composer().mode.id).toBe('auto'));

    const key = `sk-${'a1B2'.repeat(8)}`;
    env.client.say({ type: 'session.send', ...place, messageId: 'msg_a', text: `Sonra ${key}`, waits: true });
    await vi.waitFor(() => expect(done()).toMatchObject({ messageId: 'msg_a', ok: true, isQueued: true }));
    await vi.waitFor(() => expect(composer().queue).toHaveLength(1));
    expect(composer().queue[0].text).not.toContain(key);
    expect(items[0].content).toContain(key);
    env.client.say({ type: 'session.unqueue', ...place, messageId: 'm3', itemId: 'q-1' });
    await vi.waitFor(() => expect(composer().queue).toEqual([]));

    env.client.say({ type: 'session.options', hostId: 'yok' });
    await vi.waitFor(() => expect(env.client.of('session.options').at(-1)).toMatchObject({ hostId: 'yok', ok: false, message: expect.any(String) }));
  });

  it('opens from the phone with what the machine offers, once and only as it was asked for', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, {});
    const summary = env.hosts.getJson.getMockImplementation();
    const sessions = new Map();
    const permissionModes = [{ id: 'manual', tier: 'ask' }, { id: 'bypassPermissions', tier: 'full', dangerous: true }];
    const answers = {
      '/api/engines/controls': { data: [{ engine: 'claude', providerID: 'claude', defaultPermissionMode: 'manual', permissionModes }] },
      '/api/engines/readiness': { data: [{ engine: 'claude', state: 'ready' }] },
      '/api/engines/claude/accounts': { supported: true, data: [{ id: 'is', label: 'İş' }, { id: 'ev', label: 'Ev' }] },
      '/api/engines/claude/accounts/is/auth/status': { loggedIn: true },
      '/api/engines/claude/accounts/ev/auth/status': { loggedIn: false },
      '/api/config/settings': {},
    };
    env.hosts.getJson.mockImplementation(async (host, route) => {
      if (route in answers) return answers[route];
      if (route.startsWith('/api/model/default')) return { data: { providerID: 'claude', id: 'haiku' } };
      if (route.startsWith('/api/model')) return { data: [{ providerID: 'claude', id: 'haiku', name: 'Haiku' }] };
      if (route.startsWith('/api/git/check')) return { isGitRepository: false };
      return summary(host, route);
    });
    Object.assign(env.hosts, {
      execute: vi.fn(async () => ({ projects: [{ id: 'p', path: '/iş', label: 'İş' }] })),
      readSession: vi.fn(async (_host, id) => {
        if (!sessions.has(id)) throw Object.assign(new Error('Session not found'), { status: 404 });
        return sessions.get(id);
      }),
      openSession: vi.fn(async (_host, session) => {
        sessions.set(session.id, session);
        return session;
      }),
    });
    const place = { hostId: 'local', sessionId: '0f8fad5b-d9cb-469f-a165-70867728950e' };
    const asked = { type: 'session.create', ...place, directory: '/iş', model: { providerID: 'claude', id: 'haiku' }, permissionMode: 'manual', accountId: 'is' };
    const done = () => env.client.of('session.done');
    expect(env.client.of('state').at(-1).sessionCreate).toBe(true);
    env.client.say({ type: 'session.places', hostId: 'local' });
    await vi.waitFor(() => expect(env.client.of('session.places').at(-1)).toMatchObject({ ok: true, projects: [{ path: '/iş', label: 'İş' }] }));
    env.client.say({ type: 'session.places', hostId: 'yok' });
    await vi.waitFor(() => expect(env.client.of('session.places').at(-1)).toMatchObject({ hostId: 'yok', ok: false, message: expect.any(String) }));

    env.client.say({ ...asked, accountId: 'ev' });
    await vi.waitFor(() => expect(done().at(-1)).toMatchObject({ action: 'create', ...place, ok: false, message: expect.stringContaining('oturum açmamış') }));
    env.client.say({ ...asked, permissionMode: 'bypassPermissions', method: 'tap' });
    await vi.waitFor(() => expect(done().at(-1)).toMatchObject({ ok: false, message: expect.stringContaining('Face ID') }));
    expect(env.hosts.openSession).not.toHaveBeenCalled();

    const before = done().length;
    env.client.say(asked);
    env.client.say(asked);
    await vi.waitFor(() => expect(done().slice(before)).toMatchObject([{ ok: true }, { ok: true }]));
    expect(env.hosts.openSession).toHaveBeenCalledOnce();
    expect(sessions.get(place.sessionId)).toMatchObject({ location: { directory: '/iş' }, permissionMode: 'manual', accountId: 'is' });
  });

  it('is listed with every other one and changed from there, a mute made elsewhere included', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, {});
    const summary = env.hosts.getJson.getMockImplementation();
    const record = { id: 'ses_x', title: 'Site', directory: '/iş/site', time: {}, metadata: {} };
    env.hosts.getJson.mockImplementation(async (host, route) => (route === '/api/session' ? { data: [record], cursor: { next: null } } : summary(host, route)));
    Object.assign(env.hosts, {
      renameSession: vi.fn(async (_host, _id, title) => void Object.assign(record, { title })),
      setSessionNotify: vi.fn(async (_host, _id, notify) => void Object.assign(record, { metadata: { openchamber: { notify } } })),
      deleteSession: vi.fn(async () => {}),
    });
    const place = { hostId: 'local', sessionId: 'ses_x' };
    const row = () => env.client.messages.filter(({ type }) => type.startsWith('sessions.')).flatMap(({ sessions = [] }) => sessions).at(-1);
    expect(env.client.of('state').at(-1).sessionCatalog).toBe(true);
    env.client.say({ type: 'sessions.all', have: {} });
    await vi.waitFor(() => expect(row()).toMatchObject({ id: 'ses_x', title: 'Site', project: 'site' }));
    env.client.say({ type: 'session.rename', ...place, title: 'Yeni ad' });
    await vi.waitFor(() => expect(row()).toMatchObject({ title: 'Yeni ad' }));
    env.client.say({ type: 'session.mute', ...place, muted: true });
    await vi.waitFor(() => expect(row()).toMatchObject({ muted: true }));
    env.client.say({ type: 'session.unread', ...place });
    await vi.waitFor(() => expect(row()).toMatchObject({ unread: true }));
    env.client.say({ type: 'session.watch', ...place });
    await vi.waitFor(() => expect(row().unread).toBeUndefined());
    env.client.say({ type: 'session.delete', ...place });
    await vi.waitFor(() => expect(env.client.of('session.done').at(-1)).toMatchObject({ action: 'delete', ok: false }));
    expect(env.hosts.deleteSession).not.toHaveBeenCalled();
  });

  it('says that a machine is away when an order cannot reach it, and never carries the order out later', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, {});
    const summary = env.hosts.getJson.getMockImplementation();
    env.hosts.deleteSession = vi.fn(async () => {});
    const connected = Promise.withResolvers();
    env.hosts.getJson.mockImplementation(async (host, route) => {
      await connected.promise;
      return summary(host, route);
    });
    vi.useFakeTimers();
    try {
      env.client.say({ type: 'session.delete', hostId: 'local', sessionId: 'ses_x', messageId: 'm1', confirmed: true });
      await vi.advanceTimersByTimeAsync(5000);
      expect(env.client.of('session.done').at(-1)).toMatchObject({ action: 'delete', messageId: 'm1', ok: false });
      connected.resolve();
      await vi.advanceTimersByTimeAsync(5000);
      expect(env.hosts.deleteSession).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is followed word by word by a client that asks for it, and as before by one that does not', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, {});
    const summary = env.hosts.getJson.getMockImplementation();
    const key = `sk-${'a1B2'.repeat(8)}`;
    const step = { type: 'tool', id: 't1', name: 'Bash', time: { created: 2, completed: 9 }, state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: key }] } };
    const records = [
      { id: 'msg_1', type: 'user', time: { created: 1 }, text: 'Başla' },
      { id: 'msg_2', type: 'assistant', time: { created: 2 }, content: [step] },
    ];
    env.hosts.getJson.mockImplementation(async (host, route) => {
      if (route.endsWith('/message/msg_2')) return { data: records[1] };
      return route.includes('/message?') ? { data: records.toReversed(), cursor: { next: null } } : summary(host, route);
    });
    const old = new Client();
    env.broker.attachClient(old);
    old.say({ type: 'hello', clientId: 'old', platform: 'ios', capabilities: APP });
    const place = { hostId: 'local', sessionId: 'ses_x' };
    expect(env.client.of('state').at(-1).sessionLive).toBe(true);
    env.client.say({ type: 'session.watch', ...place, live: true });
    old.say({ type: 'session.watch', ...place });
    await vi.waitFor(() => expect(old.of('session').at(-1)?.messages.at(-1).parts).toEqual([{ type: 'steps', count: 1, seconds: 0 }]));
    await vi.waitFor(() => expect(env.client.of('session').at(-1)?.messages.at(-1).parts[0].steps).toEqual([expect.objectContaining({ id: 't1', messageId: 'msg_2', hasOutput: true })]));
    const tell = (type, data) => env.emit({ type: `session.text.${type}`, created: 5, data: { sessionID: 'ses_x', assistantMessageID: 'msg_2', ordinal: 0, ...data } });
    tell('started');
    tell('delta', { delta: `Anahtar ${key.slice(0, 12)}` });
    await vi.waitFor(() => expect(env.client.of('session.live').at(-1)).toMatchObject({ ...place, messageId: 'msg_2', keep: 1, parts: [{ type: 'text', text: 'Anahtar sk' }] }));
    tell('delta', { delta: `${key.slice(12)} bu ` });
    await vi.waitFor(() => expect(env.client.of('session.live').at(-1)).toMatchObject({ keep: 1, parts: [{ type: 'text', text: 'Anahtar *** bu' }] }));
    env.client.say({ type: 'session.step', ...place, messageId: 'msg_2', stepId: 't1', part: 'output' });
    await vi.waitFor(() => expect(env.client.of('session.step').at(-1)).toMatchObject({ ok: true, command: 'ls', text: '***', next: null }));
    env.client.say({ type: 'session.unwatch' });
    const sent = env.client.of('session.live').length;
    tell('delta', { delta: 've sonrası ' });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(env.client.of('session.live')).toHaveLength(sent);
    expect(old.of('session.live')).toEqual([]);
  });

  it('of a job is answered from the session list and leaves its card', async () => {
    const fields = FIELDS.slice(0, 1);
    const env = await askedByJob(fields);
    inPanel(env, { forms: [{ id: 'f-1', sessionID: 'ses_job', title: '', fields }] });
    expect(await panel(env, { type: 'session.reply', sessionId: 'ses_job', itemId: 'f-1', answers: {} })).toMatchObject({ pending: { id: 'f-1' }, answer: { result: 'failed', message: expect.any(String) } });
    expect(await panel(env, { type: 'session.reply', sessionId: 'ses_job', itemId: 'f-1', answers: { color: 'blue' } })).toMatchObject({ answer: { result: 'sent' } });
    expect(env.jobs.get(env.job.id).pending).toBeFalsy();
    expect(env.client.of('error')).toEqual([]);
  });

  it('of a session Vega did not start is answered there, once, with the device it was answered on', async () => {
    const env = await setup({ capabilities: APP, device: 'My phone' });
    const phone = { name: 'My phone', app: 'mobile', os: 'ios' };
    inPanel(env, { forms: [{ id: 'f-7', sessionID: 'ses_x', title: 'Renk', fields: FIELDS.slice(0, 1) }] });
    const reply = { type: 'session.reply', sessionId: 'ses_x', itemId: 'f-7', answers: { color: 'Yeşil' } };
    expect(await panel(env, reply)).toMatchObject({ answer: { result: 'sent' } });
    expect(await panel(env, reply)).toMatchObject({ answer: { result: 'gone' } });
    expect(env.hosts.replyForm).toHaveBeenCalledExactlyOnceWith('local', 'ses_x', 'f-7', { color: 'Yeşil' }, phone);
  });

  it('is not mixed up with a permission in the session list, which keeps its own rules', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, { permissions: [deleting] });
    expect((await panel(env, { type: 'session.open', sessionId: 'ses_x' })).pending).toMatchObject({ kind: 'permission', detail: 'rm -rf dist', critical: true, irreversible: true });
    expect(await panel(env, { type: 'session.reply', sessionId: 'ses_x', itemId: 'p-1', answers: { q: 'evet' } })).toMatchObject({ answer: { result: 'failed' } });
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    expect(await panel(env, { type: 'session.reply', sessionId: 'ses_x', itemId: 'p-1', decision: 'approve', scope: 'always', method: 'faceid' })).toMatchObject({ answer: { result: 'sent' } });
    expect(env.hosts.replyPermission).toHaveBeenCalledExactlyOnceWith('local', 'ses_x', 'p-1', 'once');
  });

  it('that needs the owner is refused in the session list of a device that does not talk', async () => {
    const env = await setup({ capabilities: APP });
    inPanel(env, { permissions: [deleting] });
    const other = new Client();
    env.broker.attachClient(other);
    other.say({ type: 'hello', clientId: 'tablet', platform: 'ios', capabilities: APP });
    other.say({ type: 'session.reply', hostId: 'local', sessionId: 'ses_x', itemId: 'p-1', decision: 'approve', method: 'faceid' });
    await vi.waitFor(() => expect(other.of('session').at(-1)).toMatchObject({ pending: { id: 'p-1' }, answer: { result: 'failed', message: 'Onayı yalnız konuşan cihaz verebilir.' } }));
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('of the brain for a guarded act shows the same card in the session list, and its yes counts once', async () => {
    const env = await setup({ capabilities: APP });
    const input = { to: ['biri@example.com'], subject: 'Deneme' };
    const guarded = { id: 'p-9', sessionID: 'ses_b', action: 'mcp__mail__send_message', resources: [], metadata: { input, guard: 'irreversible' }, message: 'x' };
    env.emit({ type: 'permission.asked', data: guarded });
    inPanel(env, { permissions: [guarded] });
    const { pending } = await panel(env, { type: 'session.open', sessionId: 'ses_b' });
    expect(pending).toMatchObject({ id: 'p-9', jobId: 'vega', irreversible: true, fields: expect.any(Array) });
    expect(await panel(env, { type: 'session.reply', sessionId: 'ses_b', itemId: 'p-9', decision: 'deny' })).toMatchObject({ answer: { result: 'sent' } });
    expect(env.hosts.replyPermission).toHaveBeenCalledExactlyOnceWith('local', 'ses_b', 'p-9', 'reject');
  });

  it('whose form is gone is answered in a new turn', async () => {
    const env = await askedWithForm();
    await vi.waitFor(() => expect(card(env.client)).not.toBeNull());
    env.hosts.replyForm.mockRejectedValueOnce(new Error('Form request not found'));
    tap(env.client, card(env.client), 'blue');
    await vi.waitFor(() => expect(env.brain.sent.at(-1)).toContain('sorusuna cevabım: Mavi'));
    expect(env.hosts.interruptSession).toHaveBeenCalledTimes(1);
  });

  it('asked with a form is read with its options to an app without cards', async () => {
    const env = await askedWithForm(undefined, { capabilities: ['utterance'] });
    await vi.waitFor(() => expect(env.voice.spoken).toContain('Hangi renk? Seçenekler: Kırmızı, Mavi.'));
  });

  it('is cleared with the history', async () => {
    const { client, broker } = await askedByBrain();
    await broker.clearHistory();
    await vi.waitFor(() => expect(card(client)).toBeNull());
  });
});

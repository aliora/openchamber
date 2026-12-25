import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBroker } from './broker.js';
import { createConversationLog } from './conversation-log.js';
import { createJobStore } from './jobs.js';
import { NOTHING_NEW_LINE } from './nap.js';

class Client extends EventEmitter {
  readyState = 1;
  messages = [];

  send(data) {
    if (!Buffer.isBuffer(data)) this.messages.push(JSON.parse(data));
  }

  say(message) {
    this.emit('message', Buffer.from(JSON.stringify(message)), false);
  }

  sound() {
    this.emit('message', Buffer.alloc(3200, 1), true);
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
  discarded = 0;
  discardInput() {
    this.discarded += 1;
  }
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

const APP = ['utterance', 'work', 'media', 'nap'];

const setup = async ({ capabilities = APP, awake = true, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-broker-nap-')) } = {}) => {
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
  const brain = { sent: [], hostId: 'local', sessionId: 'ses_b', send: async (text) => void brain.sent.push(text), close: vi.fn(), isBrain: (_host, id) => id === 'ses_b' };
  let hub;
  const hosts = {
    list: () => [{ id: 'local', label: 'Mac', online: true }],
    labelOf: () => 'Mac',
    execute: vi.fn(async (_host, action) => (action === 'session.messages' ? { messages: [{ text: 'Diskte iki yüz gigabayt boş.' }] } : { projects: [{ label: 'Orman Feneri' }] })),
    getJson: vi.fn(async () => ({ sessions: [] })),
    replyPermission: vi.fn(async () => {}),
    interruptSession: vi.fn(async () => {}),
    subscribe: (_host, listener) => {
      hub = listener;
      return () => {};
    },
  };
  const conversationLog = createConversationLog({ dir: path.join(dir, 'log') });
  const manager = { summarize: vi.fn(async () => '') };
  const jobs = createJobStore({ persistPath: path.join(dir, 'jobs.json') });
  const google = [];
  const phoneVoice = {
    ticket: vi.fn(async () => 'wss://hearing.example/one-use'),
    openGoogle: vi.fn(() => {
      const ear = { heard: 0, cancelled: false, push: () => (ear.heard += 1), cancel: () => (ear.cancelled = true), finish: async () => 'Merhaba Vega.' };
      google.push(ear);
      return ear;
    }),
  };
  const broker = createBroker({
    conversationLog,
    createGemini: () => {
      throw new Error('not used');
    },
    createFallback: () => voice,
    brain,
    talker,
    speechOut: { warm: async () => {} },
    phoneVoice,
    voiceStages: () => ({ hearing: { stage: 'google', note: 'Duyma: Google' }, speech: { stage: 'elevenlabs', note: null } }),
    jobs,
    hosts,
    manager,
    settings: () => ({ silenceTimeoutSec: 90, voiceApprovable: [], criticalPatterns: [] }),
    getApiKey: () => null,
    honestyLogPath: path.join(dir, 'honesty.log'),
    napPath: path.join(dir, 'nap.json'),
    auditLogPath: path.join(dir, 'audit.jsonl'),
    logger: { info() {}, warn() {} },
  });
  cleanups.push(async () => {
    await broker.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const join = (clientId, abilities = APP) => {
    const joined = new Client();
    broker.attachClient(joined);
    joined.say({ type: 'hello', clientId, platform: 'ios', capabilities: abilities });
    return joined;
  };
  const client = join('phone', capabilities);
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
  const event = (type, data = {}) => hub({ type, data: { sessionID: 'ses_b', ...data } });
  const napping = async () => {
    client.say({ type: 'utterance', id: 'uyu', text: 'Vega uyu.', final: true, startedAgoMs: 500 });
    await vi.waitFor(() => expect(voice.spoken).toContain('Tamam, uyuyorum.'));
    expect(client.of('state').at(-1).nap).toEqual({ since: expect.any(Number) });
  };
  /** Gives the brain work that is still running. */
  const startWork = async () => {
    (await hear('is', 'Diskte ne kadar yer var?')).resolve({ status: 'done', text: '', handoff: 'Boş yeri ölç' });
    await vi.waitFor(() => expect(brain.sent).toHaveLength(1));
    event('session.execution.started');
  };
  const lines = (from = client) => from.of('transcript').filter((line) => line.final !== false).map(({ role, text }) => `${role}: ${text}`);
  return { google, phoneVoice, dir, jobs, manager, broker, client, join, voice, talker, hosts, brain, turns, hear, conversationLog, event, napping, startWork, lines };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe('nap', () => {
  it('starts on the order without asking a model, and says one sentence', async () => {
    const { client, voice, turns, brain, napping, lines } = await setup();
    await napping();
    await settle();
    expect(voice.spoken).toEqual(['Tamam, uyuyorum.']);
    expect(lines()).toEqual(['user: Vega uyu.', 'vega: Tamam, uyuyorum.']);
    expect(turns).toHaveLength(0);
    expect(brain.sent).toEqual([]);
    expect(client.of('state').at(-1).state).not.toBe('asleep');
  });

  it('gives nothing written or heard during it to a model, then or after waking', async () => {
    const { client, voice, turns, brain, napping, hear, lines } = await setup();
    await napping();
    client.say({ type: 'text', text: 'Bana gizli bir liste yaz' });
    client.say({ type: 'utterance', id: 'u1', text: 'Bu akşam ne yesek?', final: true });
    client.say({ type: 'utterance', id: 'u2', text: 'Çocuk uyan', final: false });
    await settle();
    expect(turns).toHaveLength(0);
    expect(brain.sent).toEqual([]);
    expect(voice.spoken).toHaveLength(1);
    expect(client.of('transcript')).toContainEqual(expect.objectContaining({ text: 'Bana gizli bir liste yaz', napping: true }));
    expect(lines().join()).not.toContain('yesek');

    client.say({ type: 'utterance', id: 'u3', text: 'Vega uyan', final: true });
    await vi.waitFor(() => expect(voice.spoken).toContain(NOTHING_NEW_LINE));
    expect(client.of('state').at(-1).nap).toBeNull();
    // Sent again after a lost answer: still not for Vega.
    client.say({ type: 'utterance', id: 'u1', text: 'Bu akşam ne yesek?', final: true });
    await settle();
    expect(turns).toHaveLength(0);
    const next = await hear('u4', 'Saat kaç?');
    expect(JSON.stringify(next)).not.toContain('gizli bir liste');
    expect(brain.sent).toEqual([]);
  });

  it('shows a written line as napping to a client that joins later', async () => {
    const { client, join, napping } = await setup();
    await napping();
    client.say({ type: 'text', text: 'Yarın süt al' });
    const later = join('tablet');
    await vi.waitFor(() => expect(later.of('history').at(-1).lines.at(-1)).toMatchObject({ text: 'Yarın süt al', napping: true }));
  });

  it('lets running work go on and tells it only on waking', async () => {
    const { client, voice, brain, hosts, event, napping, startWork, lines } = await setup();
    await startWork();
    await napping();
    const before = voice.spoken.length;
    event('session.execution.succeeded');
    await vi.waitFor(() => expect(client.of('work.card').at(-1)?.card.status).toBe('done'), { timeout: 3000 });
    await settle();
    expect(brain.close).not.toHaveBeenCalled();
    expect(hosts.interruptSession).not.toHaveBeenCalled();
    expect(voice.spoken).toHaveLength(before);
    expect(lines().join()).not.toContain('iki yüz');

    client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toMatch(/işi bitti\.$/));
    expect(voice.spoken).toHaveLength(before + 1);
    expect(lines()).toContain('vega: Diskte iki yüz gigabayt boş.');
  });

  it('tells failed work as failed', async () => {
    const { client, voice, event, napping, startWork } = await setup();
    await startWork();
    await napping();
    event('session.execution.failed', { error: { message: 'boom' } });
    await vi.waitFor(() => expect(client.of('work.card').at(-1)?.card.status).toBe('error'), { timeout: 3000 });
    client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toMatch(/hata verdi\.$/));
  });

  it('goes on when the connection drops and when the app comes back', async () => {
    vi.useFakeTimers(FAKE);
    const { client, join, voice, brain, napping, startWork } = await setup();
    await startWork();
    await napping();
    client.emit('close');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(brain.close).not.toHaveBeenCalled();
    const back = join('phone');
    back.say({ type: 'wake', rejoin: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(back.of('state').at(-1).nap).toEqual({ since: expect.any(Number) });
    const said = voice.spoken.length;
    // Opening the call again does not wake it either.
    back.say({ type: 'wake' });
    await vi.advanceTimersByTimeAsync(100);
    expect(back.of('state').at(-1).nap).not.toBeNull();
    expect(voice.spoken).toHaveLength(said);
  });

  it('leaves the call without ending the work or the nap', async () => {
    const { client, brain, napping, startWork } = await setup();
    await startWork();
    await napping();
    client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('asleep'));
    expect(client.of('state').at(-1).nap).not.toBeNull();
    expect(brain.close).not.toHaveBeenCalled();
  });

  it('is not ended by silence', async () => {
    vi.useFakeTimers(FAKE);
    const { client, napping } = await setup();
    await napping();
    await vi.advanceTimersByTimeAsync(3600_000);
    expect(client.of('state').at(-1)).toMatchObject({ nap: { since: expect.any(Number) } });
    expect(client.of('state').at(-1).state).not.toBe('asleep');
  });

  it('wakes by itself at the hour it was given', async () => {
    vi.useFakeTimers(FAKE);
    const { client, voice } = await setup();
    client.say({ type: 'text', text: 'Bir saat uyu' });
    await vi.advanceTimersByTimeAsync(100);
    expect(client.of('state').at(-1).nap.until).toBeGreaterThan(Date.now());
    expect(voice.spoken.at(-1)).toMatch(/^Tamam, uyuyorum, uyanma saatim \d\d:\d\d\.$/);
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(client.of('state').at(-1).nap).not.toBeNull();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(client.of('state').at(-1).nap).toBeNull();
    expect(voice.spoken.at(-1)).toBe(NOTHING_NEW_LINE);
  });

  it('is the same on every device, and any of them wakes it', async () => {
    const { client, join, napping } = await setup();
    const tablet = join('tablet');
    await napping();
    expect(tablet.of('state').at(-1).nap).toEqual(client.of('state').at(-1).nap);
    tablet.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(client.of('state').at(-1).nap).toBeNull());
    expect(tablet.of('state').at(-1).nap).toBeNull();
  });

  it('starts and ends with the button', async () => {
    const { client, voice } = await setup();
    client.say({ type: 'nap', on: true });
    await vi.waitFor(() => expect(voice.spoken).toEqual(['Tamam, uyuyorum.']));
    client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toBe(NOTHING_NEW_LINE));
  });

  it('is ended by the call button of an app that does not know it', async () => {
    const { join, client, napping } = await setup();
    await napping();
    const old = join('old', ['utterance', 'work']);
    old.say({ type: 'wake', rejoin: true });
    await settle();
    expect(client.of('state').at(-1).nap).not.toBeNull();
    old.say({ type: 'wake' });
    await vi.waitFor(() => expect(client.of('state').at(-1).nap).toBeNull());
  });

  it('survives a restart of the server', async () => {
    const first = await setup();
    await first.startWork();
    await first.napping();
    await first.broker.stop();
    const second = await setup({ dir: first.dir, awake: false });
    expect(second.client.of('state').at(-1).nap).toEqual({ since: expect.any(Number) });
    second.client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(second.voice.spoken.at(-1)).toMatch(/yarıda kaldı\.$/), { timeout: 4000 });
  });

  it('shows a permission without a word and does not take a sentence as the answer', async () => {
    const { client, jobs, hosts, voice, event, napping } = await setup();
    jobs.add({ hostId: 'local', hostLabel: 'Mac', sessionId: 'ses_job', title: 'Eski derlemeyi sil', directory: '/tmp' });
    await napping();
    event('permission.asked', { sessionID: 'ses_job', id: 'p-1', action: 'bash', metadata: { input: { command: 'ls' } }, message: 'bash: ls' });
    await vi.waitFor(() => expect(client.of('pending').at(-1)?.item?.id).toBe('p-1'));
    client.say({ type: 'text', text: 'evet' });
    await settle();
    expect(voice.spoken).toHaveLength(1);
    client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toBe('Eski derlemeyi sil işi seni bekliyor.'));
    // The summary names the work; what it asks for was never read aloud, so only its card decides.
    client.say({ type: 'text', text: 'evet' });
    await settle();
    expect(hosts.replyPermission).not.toHaveBeenCalled();
    client.say({ type: 'approve', jobId: jobs.list()[0].id, itemId: 'p-1', decision: 'approve' });
    await vi.waitFor(() => expect(hosts.replyPermission).toHaveBeenCalledOnce());
  });

  it('keeps a guarded call waiting when the call is left, and names it on waking', async () => {
    const { client, hosts, voice, event, napping, startWork, lines } = await setup();
    await startWork();
    await napping();
    event('permission.asked', { id: 'g-1', action: 'mcp__mail__send_message', metadata: { guard: 'send-outside', input: { to: 'a@example.com', subject: 'Rapor' } } });
    await vi.waitFor(() => expect(client.of('pending').at(-1)?.item?.id).toBe('g-1'));
    const said = voice.spoken.length;
    client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('asleep'));
    await settle();
    expect(hosts.replyPermission).not.toHaveBeenCalled();
    expect(voice.spoken).toHaveLength(said);
    client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(lines().join()).toContain('ir işlem onayını bekliyor'), { timeout: 4000 });
    client.say({ type: 'approve', jobId: 'vega', itemId: 'g-1', decision: 'approve' });
    await vi.waitFor(() => expect(hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_b', 'g-1', 'once'));
  });

  it('keeps a guarded call of the brain waiting for the owner after the app closes', async () => {
    vi.useFakeTimers(FAKE);
    const { client, join, hosts, voice, event, napping, startWork } = await setup();
    await startWork();
    await napping();
    event('permission.asked', {
      id: 'g-1',
      action: 'mcp__mail__send_message',
      metadata: { guard: 'send-outside', input: { to: 'a@example.com', subject: 'Merhaba' } },
    });
    await vi.waitFor(() => expect(client.of('pending').at(-1)?.item?.id).toBe('g-1'));
    const said = voice.spoken.length;
    client.emit('close');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(hosts.replyPermission).not.toHaveBeenCalled();
    expect(voice.spoken).toHaveLength(said);
    const back = join('phone');
    back.say({ type: 'wake' });
    await vi.advanceTimersByTimeAsync(100);
    expect(back.of('pending').at(-1)?.item?.id).toBe('g-1');
    back.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toContain('bekliyor'));
  });

  it('holds what the brain of an ended call finishes until waking', async () => {
    const { client, brain, voice, event, napping, startWork, lines } = await setup();
    await startWork();
    brain.isBrain = () => false;
    client.say({ type: 'sleep' });
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('asleep'));
    client.say({ type: 'wake' });
    await vi.waitFor(() => expect(client.of('state').at(-1).state).toBe('listening'));
    await napping();
    const said = voice.spoken.length;
    event('session.execution.succeeded');
    await settle();
    expect(lines().join()).not.toContain('iki yüz');
    expect(voice.spoken).toHaveLength(said);
    client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(lines()).toContain('vega: Diskte iki yüz gigabayt boş.'));
  });

  it('has no model summarize a job that ends during it', async () => {
    const { client, jobs, manager, voice, event, napping } = await setup();
    const job = jobs.add({ hostId: 'local', hostLabel: 'Mac', sessionId: 'ses_job', title: 'Rapor yaz', directory: '/tmp' });
    await napping();
    event('session.execution.succeeded', { sessionID: 'ses_job' });
    await vi.waitFor(() => expect(jobs.get(job.id).status).toBe('done'));
    await settle();
    expect(manager.summarize).not.toHaveBeenCalled();
    expect(client.of('show')).toHaveLength(0);
    client.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(voice.spoken.at(-1)).toBe('Rapor yaz işi bitti.'));
  });
});

describe('hearing for a phone', () => {
  it('gives it a one-use address and hears its sentence with Google', async () => {
    const { client, google, turns } = await setup();
    expect(client.of('state').at(-1).voiceStages.hearing.note).toBe('Duyma: Google');
    client.say({ type: 'hearing.token', id: 't1' });
    await vi.waitFor(() => expect(client.of('hearing.token')).toEqual([{ type: 'hearing.token', id: 't1', url: 'wss://hearing.example/one-use' }]));
    client.sound(); // belongs to no sentence
    client.say({ type: 'hearing.start', id: 's1' });
    client.sound();
    client.sound();
    client.say({ type: 'hearing.end', id: 's1' });
    await vi.waitFor(() => expect(client.of('hearing.text')).toEqual([{ type: 'hearing.text', id: 's1', text: 'Merhaba Vega.' }]));
    expect(google).toHaveLength(1);
    expect(google[0].heard).toBe(2);
    // The phone sends the sentence itself.
    expect(turns).toHaveLength(0);
  });

  it('hears nothing during a nap and drops the sentence it began in', async () => {
    const { client, voice, google, phoneVoice, napping } = await setup();
    client.say({ type: 'hearing.start', id: 's1' });
    client.sound();
    await napping();
    expect(google[0].cancelled).toBe(true);
    expect(voice.discarded).toBe(1);
    client.sound();
    client.say({ type: 'hearing.end', id: 's1' });
    client.say({ type: 'hearing.start', id: 's2' });
    client.sound();
    client.say({ type: 'hearing.token', id: 't1' });
    await settle();
    expect(google).toHaveLength(1);
    expect(google[0].heard).toBe(1);
    expect(phoneVoice.ticket).not.toHaveBeenCalled();
    expect(client.of('hearing.text')).toEqual([]);
  });

  it('gives no address that was asked for just before the nap', async () => {
    const { client, phoneVoice, napping } = await setup();
    let give;
    phoneVoice.ticket.mockImplementationOnce(() => new Promise((resolve) => (give = resolve)));
    client.say({ type: 'hearing.token', id: 't1' });
    await napping();
    give('wss://hearing.example/one-use');
    await settle();
    expect(client.of('hearing.token')).toEqual([]);
  });

  it('hears nothing from a phone that comes back during the nap, and hears again after it', async () => {
    const { client, join, google, phoneVoice, napping } = await setup();
    await napping();
    client.emit('close');
    const again = join('phone');
    expect(again.of('state').at(-1).nap).toEqual({ since: expect.any(Number) });
    again.say({ type: 'wake', rejoin: true });
    again.say({ type: 'hearing.token', id: 't1' });
    again.say({ type: 'hearing.start', id: 's1' });
    again.sound();
    await settle();
    expect(google).toHaveLength(0);
    expect(phoneVoice.ticket).not.toHaveBeenCalled();
    again.say({ type: 'nap', on: false });
    again.say({ type: 'hearing.start', id: 's2' });
    again.sound();
    await vi.waitFor(() => expect(google[0]?.heard).toBe(1));
  });

  it('passes the sound of a browser to no service during a nap, muted, unmuted or connected anew', async () => {
    const { join, voice, client } = await setup();
    const heard = vi.spyOn(voice, 'sendAudio');
    client.emit('close');
    const browser = join('tab', []);
    browser.say({ type: 'wake' });
    browser.sound();
    expect(heard).toHaveBeenCalledTimes(1);
    browser.say({ type: 'nap', on: true });
    await vi.waitFor(() => expect(browser.of('state').at(-1).nap).not.toBeNull());
    expect(voice.discarded).toBe(1);
    browser.sound();
    browser.say({ type: 'mic', on: false });
    browser.say({ type: 'mic', on: true });
    browser.sound();
    browser.emit('close');
    const again = join('tab', []);
    again.sound();
    again.say({ type: 'wake', rejoin: true });
    again.sound();
    await settle();
    expect(heard).toHaveBeenCalledTimes(1);
    again.say({ type: 'nap', on: false });
    await vi.waitFor(() => expect(again.of('state').at(-1).nap).toBeNull());
    again.sound();
    // Nothing of the nap was kept and sent afterwards.
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('keeps the microphone of Gemini still during a nap', async () => {
    const { client, voice, napping } = await setup();
    await napping();
    voice.discardInput = undefined;
    const heard = vi.spyOn(voice, 'sendAudio');
    client.say({ type: 'mic', on: false });
    expect(heard).not.toHaveBeenCalled();
  });

  it('lets go of the sentence when the phone is gone', async () => {
    const { client, google } = await setup();
    client.say({ type: 'hearing.start', id: 's1' });
    client.emit('close');
    expect(google[0].cancelled).toBe(true);
  });
});

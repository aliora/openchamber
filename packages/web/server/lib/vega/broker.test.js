import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAlwaysApprovals } from './always-approvals.js';
import { FALLBACK_SWITCH_LINE, KEY_REJECTED_LINE, createBroker } from './broker.js';
import { createConversationLog } from './conversation-log.js';
import { startFakeGeminiServer } from './fake-gemini-server.js';
import { fakeOpenChamberHosts } from './fake-openchamber-hosts.js';
import { createFallbackVoiceSession } from './fallback-voice.js';
import { createGeminiLiveSession } from './gemini-live.js';
import { createJobStore } from './jobs.js';
import { createNarrator } from './narrator.js';
import { PHRASES } from './narrator-phrases.js';
import { ACK_LINES } from './spoken-reply.js';
import { createVegaTranscriber, spokenWords } from './stt.js';

class FakeClient extends EventEmitter {
  readyState = 1;
  messages = [];
  audio = [];

  send(data) {
    if (Buffer.isBuffer(data)) this.audio.push(data);
    else this.messages.push(JSON.parse(data));
  }

  say(message) {
    this.emit('message', Buffer.from(JSON.stringify(message)), false);
  }

  speak(bytes = 320) {
    this.audioFrame(Buffer.alloc(bytes));
  }

  audioFrame(pcm) {
    this.emit('message', pcm, true);
  }

  of(type) {
    return this.messages.filter((message) => message.type === type);
  }

  lastState() {
    return this.of('state').at(-1);
  }
}

const waitFor = async (predicate, timeoutMs = 4000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const injected = (fake) =>
  fake.received
    .map((message) => message.clientContent?.turns?.[0]?.parts?.[0]?.text ?? message.realtimeInput?.text)
    .filter((text) => text?.startsWith('[ANLATICI]'))
    .map((text) => text.match(/"([^"]+)"$/)[1]);

const fakeHosts = () => {
  const listeners = new Map();
  return {
    list: () => [
      { id: 'local', label: 'Mac', online: true },
      { id: 'pi5', label: 'Pi5', online: true },
    ],
    labelOf: (id) => (id === 'pi5' ? 'Pi5' : 'Mac'),
    execute: vi.fn(async (hostId, action) => {
      if (action === 'projects.list') return { projects: [{ label: 'gate', path: '/srv/gate' }] };
      if (action === 'session.messages') return { messages: [{ text: 'Son 50 satırda hata yok.' }] };
      if (action === 'session.status') return { sessionStatus: { type: 'busy' } };
      return {};
    }),
    createRestrictedSession: vi.fn(async () => ({ sessionId: 's-1', permissionMode: 'manual' })),
    sessionAsks: vi.fn(async () => true),
    replyForm: vi.fn(async () => null),
    replyPermission: vi.fn(async () => null),
    setSessionAccount: vi.fn(async () => ({})),
    setSessionNotify: vi.fn(async () => ({})),
    getJson: vi.fn(async (hostId, route) => {
      if (route === '/api/engines/claude/accounts') return { supported: true, data: [{ id: 'default', label: 'Default', isDefault: true }, { id: 'acc-2', label: 'demo kişisel' }] };
      if (route.endsWith('/auth/status')) return { loggedIn: true };
      if (route.startsWith('/api/quota/claude')) {
        const left = route.endsWith('acc-2') ? 69 : 0;
        return { ok: true, usage: { windows: { '5h': { remainingPercent: left }, '7d': { remainingPercent: 70 } } } };
      }
      return { supported: false };
    }),
    has: (id) => id === 'local' || id === 'pi5',
    readRootsOf: () => [],
    readText: vi.fn(async (hostId, route) => {
      const url = new URL(route, 'http://host');
      if (url.pathname === '/api/fs/realpath') return JSON.stringify({ paths: url.searchParams.getAll('path') });
      return JSON.stringify({ entries: [{ name: 'app', isDirectory: true }, { name: '.env', isDirectory: false }, { name: 'README.md', isDirectory: false }] });
    }),
    readBytes: vi.fn(async () => ({ body: Buffer.from('boot\nAPP_KEY=base64secret\nERROR db down\n'), size: 40 })),
    subscribe: (hostId, listener) => {
      listeners.set(hostId, listener);
      return () => listeners.delete(hostId);
    },
    emit: (hostId, type, data) => listeners.get(hostId)?.({ type, data: { sessionID: 's-1', ...data } }),
    emitRaw: (hostId, event) => listeners.get(hostId)?.(event),
  };
};

const CREATE_GATE = { type: 'session.create', host: 'pi5', directory: '/srv/gate', title: 'Gate logları', prompt: 'logları oku' };

const fakeManager = () => ({
  sessionId: 'mgr-1',
  decide: vi.fn(async () => ({ say: '', actions: [CREATE_GATE], rejected: [] })),
  summarize: vi.fn(async () => 'Loglarda hata yok.'),
  rememberConversation: vi.fn(async () => ({})),
});

const running = [];

const setup = async ({
  script = {},
  settings = {},
  jobsPath,
  injectMode,
  apiKey = 'test-key',
  hosts = fakeHosts(),
  manager = fakeManager(),
  thresholds = { progressMs: 150, longMs: 60000 },
  createFallback,
  fallbackBrain = { sessionId: 'brain-1' },
  brain,
  speechOut,
  reader,
  now = Date.now,
  timers = globalThis,
  grantAllowed = true,
  logConversation = false,
  logDir,
  keepMedia = false,
  getApiKey = () => apiKey,
  sendPhonePush,
} = {}) => {
  const fake = await startFakeGeminiServer({ script });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-broker-'));
  const notify = vi.fn();
  const jobs = createJobStore({ persistPath: jobsPath ?? path.join(dir, 'jobs.json') });
  const conversationLog = logConversation ? createConversationLog({ dir: logDir ?? path.join(dir, 'conversations') }) : undefined;
  const alwaysApprovals = createAlwaysApprovals({ file: path.join(dir, 'always-approvals.json') });
  const broker = createBroker({
    createGemini: createGeminiLiveSession,
    createFallback,
    fallbackBrain,
    brain,
    speechOut,
    reader,
    createNarrator: (deps) => createNarrator({ ...deps, thresholds }),
    jobs,
    hosts,
    manager,
    settings: () => ({ silenceTimeoutSec: 30, voice: 'en-us-enya', model: 'gemini-4-live', voiceApprovable: [], criticalPatterns: [], hostLogos: {}, hostLabels: {}, ...settings }),
    getApiKey,
    notify,
    geminiUrl: fake.url,
    injectMode,
    honestyLogPath: path.join(dir, 'honesty.log'),
    auditLogPath: path.join(dir, 'auto-approvals.jsonl'),
    isConversationGrantAllowed: () => grantAllowed,
    alwaysApprovals,
    conversationLog,
    mediaDir: keepMedia ? path.join(dir, 'media') : undefined,
    sendPhonePush,
    phoneNoticesFile: path.join(dir, 'phone-notices.json'),
    logger: { warn: () => {}, info: () => {} },
    now,
    timers,
  });
  running.push({ broker, fake });
  const connect = (client = new FakeClient()) => {
    broker.attachClient(client);
    client.say({ type: 'hello', clientId: `c-${running.length}`, platform: 'web' });
    return client;
  };
  return { broker, fake, hosts, manager, jobs, notify, connect, dir, conversationLog, alwaysApprovals };
};

const wakeWith = async (env, client = env.connect()) => {
  client.say({ type: 'wake' });
  await waitFor(() => client.lastState()?.state === 'listening');
  return client;
};

const delegateScript = { onAudio: () => ({ transcript: 'gate loglarına bak', toolCall: { name: 'delegate', args: { request: 'Pi5te gate loglarına bak' } } }) };

afterEach(async () => {
  for (const { broker, fake } of running.splice(0)) {
    await broker.stop();
    await fake.close();
  }
});

describe('createBroker', () => {
  it('bridges microphone audio to Gemini and Gemini audio back to the client', async () => {
    const env = await setup();
    const client = await wakeWith(env);

    client.speak();

    await waitFor(() => client.audio.length === 3);
    expect(env.fake.received.find((message) => message.realtimeInput?.audio)).toBeTruthy();
    await waitFor(() => client.of('transcript').some((message) => message.role === 'vega' && message.final));
    expect(client.of('transcript').filter((message) => message.final).map((message) => [message.role, message.text])).toEqual([
      ['vega', 'Merhaba.'],
      ['user', 'merhaba'],
    ]);
  });

  it.each([
    ['pi5', 'pi5'],
    ['msi', 'local'],
  ])('gives the manager the default host from Settings (%s → %s)', async (configured, expected) => {
    const manager = fakeManager();
    manager.decide.mockResolvedValue({ say: '', actions: [], rejected: [] });
    const env = await setup({ script: delegateScript, manager, settings: { defaultHostId: configured } });
    const client = await wakeWith(env);

    client.speak();
    await waitFor(() => manager.decide.mock.calls.length === 1);
    expect(manager.decide.mock.calls[0][1].defaultHostId).toBe(expected);
  });

  it('answers delegate at once, then runs the manager decision, narrates the job and reads its summary', async () => {
    let releaseDecision;
    const manager = fakeManager();
    manager.decide.mockImplementation(
      () => new Promise((resolve) => {
        releaseDecision = () => resolve({ say: '', actions: [CREATE_GATE], rejected: [] });
      }),
    );
    const env = await setup({ script: delegateScript, manager });
    const client = await wakeWith(env);

    client.speak();
    await waitFor(() => env.fake.received.some((message) => message.toolResponse));
    expect(env.fake.received.find((message) => message.toolResponse).toolResponse.functionResponses[0]).toMatchObject({
      name: 'delegate',
      response: { started: true, request_id: 'req-1' },
      scheduling: 'SILENT',
    });
    await waitFor(() => Boolean(releaseDecision));
    expect(manager.decide).toHaveBeenCalledWith('Pi5te gate loglarına bak', expect.objectContaining({ projectsByHost: { local: expect.any(Array), pi5: expect.any(Array) }, defaultHostId: 'local' }));
    await waitFor(() => injected(env.fake).length === 1);
    expect(PHRASES.start).toContain(injected(env.fake)[0]);

    releaseDecision();
    await waitFor(() => env.jobs.list().length === 1);
    expect(env.hosts.createRestrictedSession).toHaveBeenCalledWith('pi5', { directory: '/srv/gate', title: 'Gate logları' });
    expect(env.hosts.execute).toHaveBeenCalledWith('pi5', 'session.send', { sessionId: 's-1', prompt: 'logları oku' });
    await waitFor(() => client.of('jobs').at(-1)?.jobs.length === 1);

    env.hosts.emit('pi5', 'session.tool.input.started', { id: 't-1', name: 'bash' });
    env.hosts.emit('pi5', 'session.tool.called', { id: 't-1', input: { command: 'tail -n 50 /var/log/gate.log' } });
    await waitFor(() => injected(env.fake).some((line) => PHRASES.logs.includes(line)));

    env.hosts.emit('pi5', 'session.execution.succeeded', {});
    await waitFor(() => injected(env.fake).includes('Loglarda hata yok.'));
    expect(injected(env.fake).some((line) => PHRASES.done.includes(line))).toBe(true);
    expect(env.manager.summarize).toHaveBeenCalledWith(expect.objectContaining({ title: 'Gate logları' }), 'Son 50 satırda hata yok.');
    expect(env.jobs.list()[0].status).toBe('done');
  });

  it('says the start line as soon as Gemini calls delegate, without the wait for the user to stop speaking', async () => {
    const env = await setup({ script: delegateScript });
    const client = await wakeWith(env);

    client.speak();
    await waitFor(() => env.fake.received.some((message) => message.toolResponse));
    const calledAt = Date.now();
    await waitFor(() => injected(env.fake).length === 1);

    expect(Date.now() - calledAt).toBeLessThan(500);
  });

  it('still waits with the start line when the user speaks again after the delegate call', async () => {
    const env = await setup();
    await wakeWith(env);
    env.fake.broadcast({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm', data: 'AAAA' } }] } } });
    env.fake.broadcast({ toolCall: { functionCalls: [{ id: 'call-1', name: 'delegate', args: { request: 'gate loglarına bak' } }] } });
    await waitFor(() => env.fake.received.some((message) => message.toolResponse));
    env.fake.broadcast({ serverContent: { inputTranscription: { text: 'bir de' } } });
    env.fake.broadcast({ serverContent: { turnComplete: true } });

    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(injected(env.fake)).toEqual([]);
    await waitFor(() => injected(env.fake).length === 1);
  });

  it('reads a question right away, shows it as pending, and sends the on-screen answer to the form field', async () => {
    const env = await setup({ script: delegateScript });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => env.jobs.list().length === 1);
    const job = env.jobs.list()[0];

    // The engine's shape: the session id is only inside the form, and an AskUserQuestion puts the question in the field.
    env.hosts.emitRaw('pi5', {
      type: 'form.created',
      data: { form: { id: 'f-1', sessionID: 's-1', title: '', fields: [{ key: 'env', title: 'Ortam', description: 'Hangi ortam?' }] } },
    });

    await waitFor(() => injected(env.fake).includes('Bir sorusu var: Hangi ortam? Ne diyeyim?'));
    expect(client.of('pending').at(-1).item).toMatchObject({ id: 'f-1', jobId: job.id, kind: 'form', critical: false });

    client.say({ type: 'answer', jobId: job.id, itemId: 'f-1', answer: 'prod' });
    await waitFor(() => env.hosts.replyForm.mock.calls.length === 1);
    expect(env.hosts.replyForm).toHaveBeenCalledWith('pi5', 's-1', 'f-1', { env: 'prod' }, { app: 'browser' });
    await waitFor(() => client.of('pending').at(-1).item === null);
  });

  it('masks secrets on a job permission card', async () => {
    const env = await setup({ script: delegateScript });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => env.jobs.list().length === 1);
    const command = 'psql postgres://admin:Sup3rSecretPw@db.example/prod -c "select 1"';
    env.hosts.emit('pi5', 'permission.asked', { id: 'p-9', action: 'bash', metadata: { input: { command } }, message: `bash: ${command}` });
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-9');
    const { item } = client.of('pending').at(-1);
    expect(`${item.title}\n${item.detail}`).not.toContain('Sup3rSecretPw');
  });

  it('approves by voice only after the user spoke, only once, and never for a critical request', async () => {
    let approveNext = false;
    const env = await setup({
      script: {
        onAudio: () =>
          approveNext
            ? { transcript: 'evet', toolCall: { name: 'approve_pending', args: { decision: 'approve' } } }
            : delegateScript.onAudio(),
      },
    });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => env.jobs.list().length === 1);

    env.hosts.emit('pi5', 'permission.asked', { id: 'p-1', action: 'bash', metadata: { input: { command: 'ls -la' } }, message: 'bash: ls -la' });
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-1');
    expect(await env.broker.handleToolCall({ name: 'approve_pending', args: { decision: 'approve' } })).toEqual({
      ok: false,
      reason: 'kullanıcıdan sesli cevap gelmedi',
    });

    approveNext = true;
    await waitFor(() => client.of('transcript').some((message) => message.final && message.text.includes('izin istiyor')));
    client.speak();
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 1);
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('pi5', 's-1', 'p-1', 'once');

    env.hosts.emit('pi5', 'permission.asked', { id: 'p-2', action: 'bash', metadata: { input: { command: 'rm -rf build' } }, message: 'bash: rm -rf build' });
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-2');
    expect(client.of('pending').at(-1).item).toMatchObject({ critical: true, irreversible: true });
    await waitFor(() => env.fake.received.filter((message) => message.toolResponse).length === 2);
    client.speak();
    await waitFor(() => env.fake.received.filter((message) => message.toolResponse).length === 3);
    expect(env.fake.received.filter((message) => message.toolResponse).at(-1).toolResponse.functionResponses[0].response).toEqual({
      ok: false,
      reason: 'ekrandan onay gerekiyor',
    });
    expect(env.fake.received.filter((message) => message.toolResponse).at(-1).toolResponse.functionResponses[0]).not.toHaveProperty('scheduling');
    expect(env.hosts.replyPermission).toHaveBeenCalledTimes(1);

    const job = env.jobs.list()[0];
    client.say({ type: 'approve', jobId: job.id, itemId: 'p-2', decision: 'approve' });
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 2);
    expect(env.hosts.replyPermission).toHaveBeenLastCalledWith('pi5', 's-1', 'p-2', 'once');
  });

  it('gives voice to the client that woke last and tells the other one', async () => {
    const env = await setup();
    const first = await wakeWith(env);
    const second = env.connect();
    second.say({ type: 'wake' });

    await waitFor(() => first.lastState()?.reason === 'başka cihazda');
    expect(second.lastState().reason).toBeUndefined();
    const audioBefore = env.fake.received.filter((message) => message.realtimeInput?.audio).length;
    first.speak();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.fake.received.filter((message) => message.realtimeInput?.audio).length).toBe(audioBefore);
  });

  it('knows the device the call is on, and none while there is no call', async () => {
    const env = await setup();
    expect(env.broker.speaker().device).toBeUndefined();
    const phone = env.connect();
    phone.say({ type: 'hello', clientId: 'phone', platform: 'ios', device: 'My phone' });
    await wakeWith(env, phone);
    expect(env.broker.speaker().device).toEqual({ name: 'My phone', app: 'mobile', os: 'ios' });

    const desktop = env.connect();
    const origin = { name: 'office-pc', app: 'desktop', os: 'windows' };
    desktop.say({ type: 'hello', clientId: 'desktop', platform: 'desktop', origin });
    desktop.say({ type: 'wake' });
    await waitFor(() => phone.lastState()?.reason === 'başka cihazda');
    expect(env.broker.speaker().device).toEqual(origin);
  });

  it('gives a client coming back after a drop its own call, never the call of another device', async () => {
    const env = await setup();
    const phone = env.connect();
    phone.say({ type: 'hello', clientId: 'phone', platform: 'ios' });
    await wakeWith(env, phone);
    const phoneAgain = env.connect();
    phoneAgain.say({ type: 'hello', clientId: 'phone', platform: 'ios' });
    phoneAgain.say({ type: 'wake', rejoin: true });
    await waitFor(() => phone.lastState()?.reason === 'başka cihazda');
    expect(phoneAgain.lastState().reason).toBeUndefined();

    const desktop = env.connect();
    desktop.say({ type: 'hello', clientId: 'desktop', platform: 'desktop' });
    desktop.say({ type: 'wake' });
    await waitFor(() => phoneAgain.lastState()?.reason === 'başka cihazda');
    const { conversationId } = desktop.lastState();
    phoneAgain.say({ type: 'wake', rejoin: true });
    phoneAgain.say({ type: 'mic', on: false });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(desktop.lastState()).toMatchObject({ state: 'listening', conversationId });
    expect(desktop.lastState().reason).toBeUndefined();
    expect(phoneAgain.lastState().reason).toBe('başka cihazda');
  });

  it('picks persisted jobs up after a restart and finishes those that ended meanwhile, notifying with no client', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-restart-'));
    const jobsPath = path.join(dir, 'jobs.json');
    createJobStore({ persistPath: jobsPath }).add({ hostId: 'pi5', hostLabel: 'Pi5', sessionId: 's-1', title: 'Gate logları' });
    const hosts = fakeHosts();
    hosts.execute.mockImplementation(async (hostId, action) => {
      if (action === 'session.status') return { sessionStatus: { type: 'idle' } };
      if (action === 'session.messages') return { messages: [{ text: 'tamamlandı' }] };
      return {};
    });

    const env = await setup({ jobsPath, hosts });

    await waitFor(() => env.jobs.list()[0].status === 'done');
    expect(env.notify).toHaveBeenCalledWith('Vega', 'Gate logları bitti');
    await waitFor(() => env.manager.summarize.mock.calls.length === 1);
  });

  it('says the job was stopped when it is aborted, without a summary', async () => {
    const env = await setup({ script: delegateScript });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => env.jobs.list().length === 1);

    env.hosts.emit('pi5', 'session.execution.interrupted', { reason: 'user' });

    await waitFor(() => injected(env.fake).some((line) => PHRASES.stopped.includes(line)));
    expect(injected(env.fake).some((line) => PHRASES.done.includes(line))).toBe(false);
    expect(env.manager.summarize).not.toHaveBeenCalled();
  });

  it('sleeps after the silence timeout, remembers the talk, and resumes with the handle on wake', async () => {
    const env = await setup({ settings: { silenceTimeoutSec: 0.3 } });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => client.of('transcript').some((message) => message.final));

    await waitFor(() => client.lastState().state === 'asleep', 3000);
    await waitFor(() => env.fake.connections === 0);
    await waitFor(() => env.manager.rememberConversation.mock.calls.length === 1);
    expect(env.manager.rememberConversation.mock.calls[0][0]).toContain('user: merhaba');

    await wakeWith(env, client);
    const setups = env.fake.received.filter((message) => message.setup);
    expect(setups).toHaveLength(2);
    expect(setups[1].setup.sessionResumption).toEqual({ handle: 'h-1' });
  });

  it('keeps the call open while the microphone is muted and sleeps on silence once it is back on', async () => {
    const env = await setup({ settings: { silenceTimeoutSec: 0.3 } });
    const client = await wakeWith(env);
    client.say({ type: 'mic', on: false });
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(client.lastState().state).not.toBe('asleep');
    expect(env.fake.connections).toBe(1);

    client.say({ type: 'mic', on: true });
    await waitFor(() => client.lastState().state === 'asleep', 3000);
  });

  it('ends the cut sentence with silence on mute, and takes the mute only from the speaking client', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    const sentAudio = () => env.fake.received.filter((message) => message.realtimeInput?.audio);
    env.connect().say({ type: 'mic', on: false });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sentAudio()).toHaveLength(0);

    client.say({ type: 'mic', on: false });
    await waitFor(() => sentAudio().length === 1);
    const silence = Buffer.from(sentAudio()[0].realtimeInput.audio.data, 'base64');
    expect(silence.length).toBe(32000);
    expect(silence.every((byte) => byte === 0)).toBe(true);

    client.speak();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sentAudio()).toHaveLength(1);
    client.say({ type: 'mic', on: true });
    client.speak();
    await waitFor(() => sentAudio().length > 1);
  });

  it('stays asleep when told to sleep while a reconnect is pending', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    env.fake.dropClients();
    await waitFor(() => client.lastState().state === 'connecting');

    client.say({ type: 'sleep' });
    await waitFor(() => client.lastState().state === 'asleep');
    await new Promise((resolve) => setTimeout(resolve, 800));

    expect(client.lastState().state).toBe('asleep');
    expect(env.fake.connections).toBe(0);
  });

  it('keeps Gemini asleep for a progress line and only writes it to the transcript', async () => {
    const env = await setup({
      script: delegateScript,
      settings: { silenceTimeoutSec: 0.3 },
      thresholds: { progressMs: 60000, longMs: 1200 },
    });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => env.jobs.list().length === 1);
    await waitFor(() => client.lastState().state === 'asleep');
    const setups = env.fake.received.filter((message) => message.setup).length;

    await waitFor(() => client.of('transcript').some((message) => message.final && PHRASES.long.includes(message.text)));

    expect(client.lastState().state).toBe('asleep');
    expect(env.fake.received.filter((message) => message.setup)).toHaveLength(setups);
  });

  it('falls back to text mode on depleted credits and sends typed requests to the manager', async () => {
    const manager = fakeManager();
    manager.decide.mockResolvedValue({ say: 'İki iş sürüyor.', actions: [{ type: 'none' }], rejected: [] });
    const env = await setup({ script: { failSetup: { code: 1011, reason: 'Your prepayment credits are depleted.' } }, manager });
    const client = env.connect();

    client.say({ type: 'text', text: 'durum ne' });

    await waitFor(() => client.of('transcript').some((message) => message.role === 'vega'));
    expect(client.lastState()).toMatchObject({ state: 'asleep', voiceAvailable: false, reason: 'Ses kapalı: Gemini kredisi yok' });
    expect(manager.decide).toHaveBeenCalledWith('durum ne', expect.any(Object));
    expect(client.of('transcript').map((message) => [message.role, message.text])).toEqual([
      ['user', 'durum ne'],
      ['narrator', expect.any(String)],
      ['vega', 'İki iş sürüyor.'],
    ]);
  });

  it('reports no key as text mode without calling Gemini', async () => {
    const env = await setup({ apiKey: null });
    const client = env.connect();
    client.say({ type: 'wake' });
    await waitFor(() => client.lastState()?.voiceAvailable === false);
    expect(client.lastState().reason).toBe('Ses kapalı: Gemini anahtarı yok');
    expect(env.fake.received).toHaveLength(0);
  });

  it('refuses a job\'s pending permission from any client while its owner is gone', async () => {
    const env = await setup();
    const wsA = await wakeWith(env);
    const wsB = env.connect();
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => env.jobs.list().length === 1);
    env.hosts.emit('pi5', 'permission.asked', { id: 'p-1', action: 'bash', metadata: { input: { command: 'rm -rf build' } }, message: 'bash: rm -rf build' });
    await waitFor(() => wsA.of('pending').at(-1)?.item?.id === 'p-1');
    const { jobId } = wsA.of('pending').at(-1).item;

    wsA.emit('close');
    wsB.say({ type: 'approve', jobId, itemId: 'p-1', decision: 'approve', method: 'faceid' });
    await waitFor(() => wsB.of('error').length === 1);
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('refuses to write to its own job once the session was switched to a mode that runs without asking', async () => {
    const manager = fakeManager();
    const env = await setup({ manager });
    await wakeWith(env);
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => env.jobs.list().length === 1);
    env.hosts.sessionAsks.mockResolvedValue(false);
    manager.decide.mockResolvedValueOnce({ say: '', actions: [{ type: 'session.send', host: 'pi5', sessionId: 's-1', prompt: 'devam et' }], rejected: [] });
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate işine devam et' } });
    await waitFor(() => injected(env.fake).some((line) => line.startsWith('Başlatamadım')));
    expect(env.hosts.sessionAsks).toHaveBeenCalledWith('pi5', 's-1');
    expect(env.hosts.execute).not.toHaveBeenCalledWith('pi5', 'session.send', { sessionId: 's-1', prompt: 'devam et' });
  });

  it('masks secrets in a failure it says and in a tool reason it hands Gemini', async () => {
    const leak = 'connect https://admin:SuperSecret99@db.example/x failed key=AIzaSyA1234567890abcdefghijklmnopqrstu sk-ant-api03-abcdefghijklmnopqrstuvwx db_password=hunter2hunter2';
    const manager = fakeManager();
    manager.decide.mockRejectedValueOnce(new Error(leak));
    const env = await setup({ manager });
    await wakeWith(env);
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => injected(env.fake).some((line) => line.startsWith('Yönetici hata verdi')));
    const said = injected(env.fake).find((line) => line.startsWith('Yönetici hata verdi'));
    for (const secret of ['SuperSecret99', 'AIzaSyA1234567890', 'sk-ant-api03-abc', 'hunter2hunter2']) expect(said).not.toContain(secret);
  });

  it('answers a job\'s question only after the user spoke this turn', async () => {
    const env = await setup();
    await wakeWith(env);
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => env.jobs.list().length === 1);
    env.hosts.emit('pi5', 'form.created', { form: { id: 'f-1', title: 'Hangi şerit?', fields: [{ key: 'q', title: 'Şerit', type: 'string' }] } });
    await waitFor(() => env.jobs.list()[0].pending?.id === 'f-1');
    expect(await env.broker.handleToolCall({ name: 'answer_pending', args: { answer: 'iki' } })).toEqual({ ok: false, reason: 'kullanıcıdan sesli cevap gelmedi' });
    expect(env.hosts.replyForm).not.toHaveBeenCalled();
  });

  it('notifies when a job ends while no client is connected', async () => {
    const env = await setup();
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => env.jobs.list().length === 1);

    env.hosts.emit('pi5', 'session.execution.failed', { error: { message: 'exit 1' } });

    await waitFor(() => env.notify.mock.calls.length === 1);
    expect(env.notify).toHaveBeenCalledWith('Vega', 'Gate logları bitti');
    expect(env.jobs.list()[0].status).toBe('error');
  });

  it('says a quota failure with its reset time, from the manager, from a job and from the reader, instead of "did not understand"', async () => {
    const quota = "You've hit your 5-hour limit · resets 12am (Europe/Istanbul)";
    const manager = { ...fakeManager(), decide: vi.fn(async () => Promise.reject(new Error(quota))) };
    const reader = { sessionId: 'reader-1', warm: vi.fn(async () => {}), think: vi.fn(async () => Promise.reject(new Error(quota))) };
    const env = await setup({ manager, reader });
    await wakeWith(env);
    const line = "Claude'un 5 saatlik kotası doldu; 00:00 itibarıyla yenileniyor. demo kişisel hesabında kota var; Vega'yı oraya geçireyim mi?";

    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'durum ne' } });
    await waitFor(() => injected(env.fake).includes(line));

    await env.broker.handleToolCall({ name: 'explain_file', args: { path: 'gate/storage/app.log', host: 'Pi5', question: 'ne diyor' } });
    await waitFor(() => injected(env.fake).filter((text) => text === line).length === 2);

    manager.decide.mockResolvedValueOnce({ say: '', actions: [CREATE_GATE], rejected: [] });
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => env.jobs.list().length === 1);
    env.hosts.emit('pi5', 'session.execution.failed', { error: { message: quota } });
    await waitFor(() => injected(env.fake).includes(`Gate logları: ${line}`));
    expect(manager.summarize).not.toHaveBeenCalled();
    expect(injected(env.fake).some((text) => /anlayamadım|Yönetici hata verdi|Okuyamadım/.test(text))).toBe(false);
  });

  it('masks and clips secrets in every failure it says, from the manager, a job start, the reader and a job', async () => {
    const leak = 'Proxy 502 via https://demo:MyLivePass123@gw.internal/api?token=secret_tok_999';
    const manager = { ...fakeManager(), decide: vi.fn(async () => Promise.reject(new Error(leak))) };
    const reader = { sessionId: 'reader-1', warm: vi.fn(async () => {}), think: vi.fn(async () => Promise.reject(new Error(leak))) };
    const env = await setup({ manager, reader });
    await wakeWith(env);

    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'durum ne' } });
    await waitFor(() => injected(env.fake).some((text) => text.startsWith('Yönetici hata verdi')));
    await env.broker.handleToolCall({ name: 'explain_file', args: { path: 'gate/storage/app.log', host: 'Pi5', question: 'ne diyor' } });
    await waitFor(() => injected(env.fake).some((text) => text.startsWith('Okuyamadım')));
    manager.decide.mockResolvedValueOnce({ say: '', actions: [CREATE_GATE], rejected: [] });
    env.hosts.createRestrictedSession.mockRejectedValueOnce(new Error(leak));
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => injected(env.fake).some((text) => text.startsWith('Başlatamadım')));

    const said = injected(env.fake).filter((text) => /hata verdi|Okuyamadım|Başlatamadım/.test(text));
    expect(said).toHaveLength(3);
    for (const text of said) {
      expect(text).not.toMatch(/MyLivePass123|secret_tok_999/);
      expect(text.length).toBeLessThan(120);
    }
  });

  it('switches Vega to another account only through the gate, and says which sessions stay behind', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    expect(await env.broker.handleToolCall({ name: 'switch_account', args: { account: 'kişisel' } })).toMatchObject({ pending: true });
    await waitFor(() => client.of('pending').at(-1)?.item?.title === "Mac · Vega'yı demo kişisel hesabına geçir");
    expect(env.hosts.setSessionAccount).not.toHaveBeenCalled();

    env.hosts.setSessionAccount.mockRejectedValueOnce(new Error('This session is still answering.'));
    const { id } = client.of('pending').at(-1).item;
    client.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve' });
    await waitFor(() => injected(env.fake).includes('1 oturum şu an çalıştığı için eski hesapta bitecek.'));
    expect(env.hosts.setSessionAccount).toHaveBeenCalledWith('local', 'mgr-1', 'acc-2');
    expect(injected(env.fake)).toContain("Vega'yı demo kişisel hesabına geçiriyorum.");
  });

  it('names the machine it cannot reach when a job cannot start', async () => {
    const env = await setup();
    await wakeWith(env);
    env.hosts.createRestrictedSession.mockRejectedValueOnce(new Error('fetch failed'));
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'gate' } });
    await waitFor(() => injected(env.fake).includes('Pi5 makinesine ulaşamıyorum; kapalı olabilir ya da ağ yok.'));
  });

  it('injects through realtimeInput.text when that mode is chosen', async () => {
    const env = await setup({ injectMode: 'realtime' });
    await wakeWith(env);

    env.broker.injectText('Loglara bakıyorum.');

    await waitFor(() => env.fake.received.some((message) => message.realtimeInput?.text));
    expect(injected(env.fake)).toEqual(['Loglara bakıyorum.']);
    expect(env.fake.received.some((message) => message.clientContent)).toBe(false);
  });

  it('refuses permission requests from the manager and the fallback brain sessions', async () => {
    const env = await setup();
    env.hosts.emit('local', 'permission.asked', { sessionID: 'mgr-1', id: 'p-9', action: 'bash' });
    env.hosts.emit('local', 'permission.asked', { sessionID: 'brain-1', id: 'p-10', action: 'read' });
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 2);
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'mgr-1', 'p-9', 'reject');
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'brain-1', 'p-10', 'reject');
  });

  it('logs unprompted claims of success to the honesty log', async () => {
    const env = await setup({ script: { onAudio: () => ({ transcript: 'ne oldu', reply: 'Tamam, buldum.' }) } });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => fs.existsSync(path.join(env.dir, 'honesty.log')));
    expect(fs.readFileSync(path.join(env.dir, 'honesty.log'), 'utf8')).toContain('Tamam, buldum.');
    expect(fs.statSync(path.join(env.dir, 'honesty.log')).mode & 0o777).toBe(0o600);
  });

  it('narrows an honesty log an older version left readable', async () => {
    const env = await setup({ script: { onAudio: () => ({ transcript: 'ne oldu', reply: 'Tamam, buldum.' }) } });
    const logPath = path.join(env.dir, 'honesty.log');
    fs.writeFileSync(logPath, '', { mode: 0o644 });
    fs.chmodSync(logPath, 0o644);
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => fs.readFileSync(logPath, 'utf8').includes('Tamam, buldum.'));
    expect(fs.statSync(logPath).mode & 0o777).toBe(0o600);
  });

  it('keeps the quoted frame of an injected line intact when the line itself has double quotes', async () => {
    const env = await setup();
    const client = await wakeWith(env);

    env.broker.injectText('İzin istiyor: echo "---" | head -20. Onaylıyor musun?');

    await waitFor(() => client.of('transcript').some((message) => message.final && message.role === 'narrator'));
    expect(injected(env.fake)).toEqual(["İzin istiyor: echo '---' | head -20. Onaylıyor musun?"]);
  });

  it('does not count a real result it was told to read as an unprompted claim', async () => {
    const env = await setup();
    const client = await wakeWith(env);

    env.broker.injectText('Loglarda sorun yok.', { role: 'vega' });

    await waitFor(() => client.of('transcript').some((message) => message.final && message.text === 'Loglarda sorun yok.'));
    expect(fs.existsSync(path.join(env.dir, 'honesty.log'))).toBe(false);
  });
});

const loudAudio = (ms) => {
  const buffer = Buffer.alloc(ms * 32);
  for (let offset = 0; offset < buffer.length; offset += 2) buffer.writeInt16LE(10000, offset);
  return buffer;
};

/** The real fallback session with its speech recognition, model and synthesis replaced. */
const fakeFallback = ({ heard = [], decide = () => '{"say":"Tamam.","tool":null}' } = {}) => {
  const factory = vi.fn(() =>
    createFallbackVoiceSession({
      openTranscriber: async () => {
        const transcriber = new EventEmitter();
        transcriber.appendPcm16 = () => {};
        transcriber.commit = () => setImmediate(() => transcriber.emit('transcript', { transcript: heard.shift() ?? '' }));
        transcriber.close = () => {};
        return transcriber;
      },
      think: async ({ text }) => decide(text),
      synthesize: async () => Buffer.alloc(4800),
      logger: { warn: () => {}, info: () => {} },
    }),
  );
  return factory;
};

const speakUtterance = (client) => {
  client.emit('message', loudAudio(400), true);
  for (let i = 0; i < 7; i += 1) client.speak(3200);
};

const spoken = (client, role) => client.of('transcript').filter((message) => message.final && (!role || message.role === role)).map((message) => message.text);
const statusDecision = '{"say":"","tool":{"name":"status","args":{}}}';
const RATE_LIMITED = { code: 1011, reason: 'RESOURCE_EXHAUSTED: You exceeded your current quota (429).' };
const KEY_REFUSED = { code: 1007, reason: 'API key not valid. Please pass a valid API key.' };
const KEY_REJECTED_REASON_TEXT = "Gemini anahtarı geçersiz; yedek ses kullanılıyor. Ayarlar › Vega'dan yeni anahtar gir.";

describe('fallback voice engine', () => {
  it('starts on the fallback when there is no Gemini key, says so once, and answers with it', async () => {
    const createFallback = fakeFallback({ heard: ['durum ne'], decide: () => statusDecision });
    const env = await setup({ apiKey: null, createFallback, settings: { voiceEngine: 'auto' } });
    const client = await wakeWith(env);

    expect(client.lastState()).toMatchObject({ voiceAvailable: true, voiceEngine: 'fallback' });
    await waitFor(() => spoken(client, 'narrator').includes(FALLBACK_SWITCH_LINE));
    speakUtterance(client);
    await waitFor(() => spoken(client, 'vega').includes('Takipte iş yok.'));

    expect(spoken(client, 'user')).toEqual(['durum ne']);
    expect(env.fake.received).toHaveLength(0);
    expect(client.audio.length).toBeGreaterThan(0);
  });

  const userLines = (client) => client.of('transcript').filter((message) => message.role === 'user');

  it('grows the spoken words on one line and finishes them there', async () => {
    const createFallback = fakeFallback({ heard: [], decide: () => statusDecision });
    const env = await setup({ apiKey: null, createFallback, settings: { voiceEngine: 'auto' } });
    const client = await wakeWith(env);
    const voice = createFallback.mock.results[0].value;
    voice.emit('inputPartial', { text: 'durum', utterance: 7 });
    voice.emit('inputPartial', { text: 'durum ne', utterance: 7 });
    voice.emit('inputTranscript', { text: 'durum ne?', utterance: 7 });
    voice.emit('turnComplete');
    await waitFor(() => userLines(client).some((message) => message.final));

    expect(new Set(userLines(client).map((message) => message.id)).size).toBe(1);
    expect(userLines(client).slice(0, 2).map((message) => [message.text, message.final])).toEqual([['durum', false], ['durum ne', false]]);
    expect(userLines(client).at(-1)).toMatchObject({ text: 'durum ne?', final: true });
  });

  it('stays awake while words keep coming, however long the sentence', async () => {
    const createFallback = fakeFallback({ heard: [], decide: () => statusDecision });
    const env = await setup({ apiKey: null, createFallback, settings: { voiceEngine: 'auto', silenceTimeoutSec: 0.3 } });
    const client = await wakeWith(env);
    const voice = createFallback.mock.results[0].value;
    for (let words = 1; words <= 5; words += 1) {
      voice.emit('inputPartial', { text: 'kelime '.repeat(words).trim(), utterance: 1 });
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(client.lastState().state).toBe('listening');
    await waitFor(() => client.lastState().state === 'asleep');
  });

  it('takes back live words that joined another line, came to nothing, or were cut by the end of the call', async () => {
    const createFallback = fakeFallback({ heard: [], decide: () => statusDecision });
    const env = await setup({ apiKey: null, createFallback, settings: { voiceEngine: 'auto' } });
    const client = await wakeWith(env);
    const voice = createFallback.mock.results[0].value;
    const idOf = (text) => userLines(client).find((message) => message.text === text).id;
    const withdrawn = () => userLines(client).filter((message) => message.final && !message.text).map((message) => message.id);

    voice.emit('inputPartial', { text: 'bir', utterance: 1 });
    voice.emit('inputTranscript', { text: 'bir ', utterance: 1 });
    voice.emit('inputPartial', { text: 'iki', utterance: 2 });
    voice.emit('inputTranscript', { text: 'iki', utterance: 2 });
    expect(withdrawn()).toEqual([idOf('iki')]);
    expect(userLines(client).at(-1)).toMatchObject({ id: idOf('bir'), text: 'bir iki' });

    voice.emit('inputPartial', { text: 'hım', utterance: 3 });
    voice.emit('inputPartial', { text: '', utterance: 3 });
    voice.emit('inputPartial', { text: 'yarım', utterance: 4 });
    client.say({ type: 'sleep' });
    await waitFor(() => client.lastState().state === 'asleep');
    expect(withdrawn()).toEqual([idOf('iki'), idOf('hım'), idOf('yarım')]);
  });

  it('labels what the fallback says as the fallback, in the live transcript and in the conversation log', async () => {
    const createFallback = fakeFallback({ heard: ['durum ne'], decide: () => statusDecision });
    const env = await setup({ apiKey: null, createFallback, settings: { voiceEngine: 'auto' }, logConversation: true });
    const client = await wakeWith(env);
    await waitFor(() => spoken(client, 'narrator').includes(FALLBACK_SWITCH_LINE));
    speakUtterance(client);
    await waitFor(() => spoken(client, 'vega').includes('Takipte iş yok.'));

    const answer = client.of('transcript').filter((message) => message.role === 'vega');
    expect(answer.length).toBeGreaterThan(0);
    expect(answer.every((message) => message.source === 'fallback')).toBe(true);
    const dir = path.join(env.dir, 'conversations');
    const said = fs
      .readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
      .filter((line) => line.type === 'said' && line.text === 'Takipte iş yok.');
    expect(said).toEqual([expect.objectContaining({ source: 'fallback' })]);
  });

  it('moves to the fallback when Gemini is rate limited at setup and tries Gemini again 10 minutes later', async () => {
    let offset = 0;
    const createFallback = fakeFallback();
    const env = await setup({ script: { failSetup: RATE_LIMITED }, createFallback, settings: { voiceEngine: 'auto' }, now: () => Date.now() + offset });
    const client = await wakeWith(env);

    expect(client.lastState().voiceEngine).toBe('fallback');
    await waitFor(() => spoken(client, 'narrator').includes(FALLBACK_SWITCH_LINE));
    const setupsBefore = env.fake.received.filter((message) => message.setup).length;

    client.say({ type: 'sleep' });
    await waitFor(() => client.lastState().state === 'asleep');
    await wakeWith(env, client);
    expect(env.fake.received.filter((message) => message.setup)).toHaveLength(setupsBefore);

    client.say({ type: 'sleep' });
    await waitFor(() => client.lastState().state === 'asleep');
    offset = 10 * 60 * 1000 + 1;
    client.say({ type: 'wake' });
    await waitFor(() => env.fake.received.filter((message) => message.setup).length === setupsBefore + 1);
    await waitFor(() => client.lastState().state === 'listening');

    expect(spoken(client, 'narrator').filter((text) => text === FALLBACK_SWITCH_LINE)).toHaveLength(1);
    expect(createFallback).toHaveBeenCalledTimes(3);
  });

  it('keeps the turn Gemini dropped mid-sentence: the fallback answers the words already heard', async () => {
    const createFallback = fakeFallback({ decide: (text) => (text === 'durum ne' ? statusDecision : '{"say":"?","tool":null}') });
    const env = await setup({ createFallback, settings: { voiceEngine: 'auto' } });
    const client = await wakeWith(env);
    env.fake.broadcast({ serverContent: { inputTranscription: { text: 'durum ne' } } });
    await waitFor(() => client.of('transcript').some((message) => message.role === 'user'));

    env.fake.dropClients(RATE_LIMITED.code, RATE_LIMITED.reason);

    await waitFor(() => spoken(client, 'vega').includes('Takipte iş yok.'));
    expect(client.lastState().voiceEngine).toBe('fallback');
    expect(spoken(client, 'user')).toEqual(['durum ne']);
    expect(spoken(client, 'narrator')).toEqual([FALLBACK_SWITCH_LINE]);
  });

  it('moves to the fallback once reconnecting to a dropped Gemini runs out of attempts', async () => {
    const createFallback = fakeFallback();
    const fastReconnects = {
      setTimeout: (fn, ms) => setTimeout(fn, [500, 2000, 5000].includes(ms) ? 5 : ms),
      clearTimeout: (timer) => clearTimeout(timer),
    };
    const env = await setup({ createFallback, settings: { voiceEngine: 'auto' }, timers: fastReconnects });
    const client = await wakeWith(env);
    await env.fake.close();

    await waitFor(() => client.lastState().voiceEngine === 'fallback' && client.lastState().state === 'listening');
    await waitFor(() => spoken(client, 'narrator').includes(FALLBACK_SWITCH_LINE));
    expect(client.of('error')).toHaveLength(0);
  });

  it('moves to the fallback when Vertex refuses the model at setup', async () => {
    const createFallback = fakeFallback();
    const vertex = { voiceEngine: 'auto', geminiEndpoint: 'vertex', vertexProject: '1', vertexRegion: 'us-central1', model: 'gemini-4-live' };
    const env = await setup({ script: { vertex: {} }, createFallback, settings: vertex });
    const client = await wakeWith(env);

    expect(client.lastState().voiceEngine).toBe('fallback');
    expect(env.fake.received[0].setup.model).toBe('projects/1/locations/us-central1/publishers/google/models/gemini-4-live');
    await waitFor(() => spoken(client, 'narrator').includes(FALLBACK_SWITCH_LINE));
  });

  it('switches to the fallback without reconnecting when Vertex closes a live session with 1008', async () => {
    const createFallback = fakeFallback();
    const env = await setup({ createFallback, settings: { voiceEngine: 'auto' } });
    const client = await wakeWith(env);

    env.fake.dropClients(1008, 'Publisher model was not found or your project does not have access to it.');

    await waitFor(() => client.lastState().voiceEngine === 'fallback' && client.lastState().state === 'listening');
    expect(env.fake.received.filter((message) => message.setup)).toHaveLength(1);
  });

  it('runs only the fallback when it is chosen, without the switch line', async () => {
    const createFallback = fakeFallback({ heard: ['merhaba'], decide: () => '{"say":"Merhaba.","tool":null}' });
    const env = await setup({ createFallback, settings: { voiceEngine: 'fallback' } });
    const client = await wakeWith(env);
    speakUtterance(client);

    await waitFor(() => spoken(client, 'vega').includes('Merhaba.'));
    expect(env.fake.received).toHaveLength(0);
    expect(spoken(client, 'narrator')).toEqual([]);
  });

  it('never uses the fallback when Gemini is chosen', async () => {
    const createFallback = fakeFallback();
    const env = await setup({ script: { failSetup: RATE_LIMITED }, createFallback, settings: { voiceEngine: 'gemini' } });
    const client = env.connect();
    client.say({ type: 'wake' });

    await waitFor(() => client.lastState()?.voiceAvailable === false);
    expect(client.lastState()).toMatchObject({ state: 'asleep', voiceEngine: 'gemini' });
    expect(createFallback).not.toHaveBeenCalled();
  });

  it('moves to the fallback when Google refuses the key, even with Gemini chosen, and says why once', async () => {
    const createFallback = fakeFallback();
    const env = await setup({ script: { failSetup: KEY_REFUSED }, createFallback, settings: { voiceEngine: 'gemini' } });
    const client = await wakeWith(env);

    expect(client.lastState()).toMatchObject({ voiceAvailable: true, voiceEngine: 'fallback', reason: KEY_REJECTED_REASON_TEXT });
    await waitFor(() => spoken(client, 'narrator').includes(KEY_REJECTED_LINE));
    expect(spoken(client, 'narrator')).not.toContain(FALLBACK_SWITCH_LINE);
  });

  it('does not retry a refused key on the next wake, and tries Gemini again once a new key is saved', async () => {
    let key = 'bad-key';
    const createFallback = fakeFallback();
    const env = await setup({ script: { failSetup: KEY_REFUSED }, createFallback, settings: { voiceEngine: 'gemini' }, getApiKey: () => key });
    const client = await wakeWith(env);
    const setups = () => env.fake.received.filter((message) => message.setup).length;
    expect(setups()).toBe(1);

    client.say({ type: 'sleep' });
    await waitFor(() => client.lastState().state === 'asleep');
    await wakeWith(env, client);
    expect(setups()).toBe(1);
    expect(client.lastState()).toMatchObject({ voiceEngine: 'fallback', reason: KEY_REJECTED_REASON_TEXT });
    expect(spoken(client, 'narrator').filter((text) => text === KEY_REJECTED_LINE)).toHaveLength(1);

    client.say({ type: 'sleep' });
    await waitFor(() => client.lastState().state === 'asleep');
    key = 'new-key';
    client.say({ type: 'wake' });
    await waitFor(() => setups() === 2);
  });

  it('moves to the fallback when Google closes a live session over the key, with Gemini chosen', async () => {
    const createFallback = fakeFallback();
    const env = await setup({ createFallback, settings: { voiceEngine: 'gemini' } });
    const client = await wakeWith(env);

    env.fake.dropClients(KEY_REFUSED.code, KEY_REFUSED.reason);

    await waitFor(() => client.lastState().voiceEngine === 'fallback' && client.lastState().state === 'listening');
    expect(client.lastState().reason).toBe(KEY_REJECTED_REASON_TEXT);
  });

  it('names the missing Vertex project when Gemini is chosen', async () => {
    const settings = { voiceEngine: 'gemini', geminiEndpoint: 'vertex', vertexProject: '', vertexRegion: 'us-central1', model: 'gemini-3.8-live' };
    const env = await setup({ script: { vertex: {} }, createFallback: fakeFallback(), settings });
    const client = env.connect();
    client.say({ type: 'wake' });
    await waitFor(() => client.lastState().reason?.includes('Vertex proje numarası'));
    expect(client.lastState()).toMatchObject({ state: 'asleep', voiceAvailable: false });
    expect(env.fake.requestUrls).toHaveLength(0);
  });

  it('talks on the fallback and names the missing Vertex project in auto mode', async () => {
    const settings = { voiceEngine: 'auto', geminiEndpoint: 'vertex', vertexProject: '', vertexRegion: 'us-central1', model: 'gemini-3.8-live' };
    const env = await setup({ script: { vertex: {} }, createFallback: fakeFallback(), settings });
    const client = await wakeWith(env);
    expect(client.lastState()).toMatchObject({ voiceAvailable: true, voiceEngine: 'fallback' });
    expect(client.lastState().reason).toContain('Vertex proje numarası');
    expect(env.fake.requestUrls).toHaveLength(0);
  });

  it('approves by voice on the fallback only after the user spoke', async () => {
    const createFallback = fakeFallback({ heard: ['evet'], decide: () => '{"say":"","tool":{"name":"approve_pending","args":{"decision":"approve"}}}' });
    const env = await setup({ createFallback, settings: { voiceEngine: 'fallback' } });
    const client = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'loglara bak' } });
    await waitFor(() => env.hosts.execute.mock.calls.some(([, action]) => action === 'session.send'));
    env.hosts.emit('pi5', 'permission.asked', { id: 'p-1', action: 'bash', metadata: { input: { command: 'ls -la' } }, message: 'bash: ls -la' });

    expect(await env.broker.handleToolCall({ name: 'approve_pending', args: { decision: 'approve' } })).toEqual({ ok: false, reason: 'kullanıcıdan sesli cevap gelmedi' });
    speakUtterance(client);

    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 1);
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('pi5', 's-1', 'p-1', 'once');
  });
});

const startJob = async (env) => {
  await env.broker.handleToolCall({ name: 'delegate', args: { request: 'Pi5te gate loglarına bak' } });
  await waitFor(() => env.hosts.execute.mock.calls.some(([, action]) => action === 'session.send'));
  return env.jobs.list()[0];
};

const askPermission = (env, id, command, action = 'bash') =>
  env.hosts.emit('pi5', 'permission.asked', { id, action, metadata: { input: action === 'bash' ? { command } : command }, message: `${action}: ${id}` });

const auditEntries = (env) => {
  const file = path.join(env.dir, 'auto-approvals.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
};

const grantFor = async (client, method = 'faceid') => {
  await waitFor(() => client.lastState()?.conversationId);
  client.say({ type: 'grant', conversationId: client.lastState().conversationId, method });
  await waitFor(() => client.lastState().autoApprove === true);
};

describe('always approve for a job permission', () => {
  const repliesOf = (env) => env.hosts.replyPermission.mock.calls.map(([, , id, decision]) => [id, decision]);

  it('answers the next request of the same type itself, but not another irreversible type', async () => {
    const env = await setup({ script: delegateScript });
    const client = await wakeWith(env);
    const job = await startJob(env);
    askPermission(env, 'perm-1', 'rm -rf build');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'perm-1');
    expect(client.of('pending').at(-1).item.approvalType).toMatchObject({ kind: 'permission', tool: 'bash', irreversible: true });
    client.say({ type: 'approve', jobId: job.id, itemId: 'perm-1', decision: 'approve', scope: 'always', method: 'faceid' });
    await waitFor(() => repliesOf(env).length === 1);

    askPermission(env, 'perm-2', 'rm -rf dist');
    await waitFor(() => auditEntries(env).some((entry) => entry.event === 'auto_approved'));
    expect(repliesOf(env)).toEqual([['perm-1', 'once'], ['perm-2', 'once']]);
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'auto_approved', via: 'always' });

    askPermission(env, 'perm-3', 'git push origin master');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'perm-3');
    expect(repliesOf(env)).toHaveLength(2);
  });
});

const shortApprovalWindow = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms === 10000 ? 80 : ms),
  clearTimeout: (timer) => globalThis.clearTimeout(timer),
};

describe('conversation grant', () => {
  it('opens on a grant from the speaking client and says who opened it', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await grantFor(client);

    expect(client.lastState()).toMatchObject({ autoApprove: true, grantAvailable: true, autoApproveBy: { platform: 'web', method: 'faceid' } });
    expect(client.lastState().autoApproveExpiresInMs).toBeGreaterThan(59 * 60 * 1000);
    expect(client.lastState().conversationId).toMatch(/^[0-9a-f]{32}$/);
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'grant', method: 'faceid', platform: 'web' });
  });

  it('refuses a grant from another client, for another conversation, asleep, in text mode and on an unauthenticated LAN', async () => {
    const env = await setup();
    const asleep = env.connect();
    asleep.say({ type: 'grant', conversationId: 'x' });
    await waitFor(() => asleep.of('error').length === 1);

    const client = await wakeWith(env, asleep);
    const other = env.connect();
    other.say({ type: 'grant', conversationId: client.lastState().conversationId });
    client.say({ type: 'grant', conversationId: 'stale' });
    await waitFor(() => other.of('error').length === 1 && client.of('error').length === 2);
    expect(client.lastState().autoApprove).toBe(false);

    const textOnly = await setup({ apiKey: null });
    const typing = textOnly.connect();
    typing.say({ type: 'wake' });
    await waitFor(() => typing.lastState()?.voiceAvailable === false);
    expect(typing.lastState().conversationId).toBeUndefined();
    typing.say({ type: 'grant', conversationId: 'x' });
    await waitFor(() => typing.of('error').length === 1);

    const lan = await setup({ grantAllowed: false });
    const lanClient = await wakeWith(lan);
    expect(lanClient.lastState().grantAvailable).toBe(false);
    lanClient.say({ type: 'grant', conversationId: lanClient.lastState().conversationId });
    await waitFor(() => lanClient.of('error').length === 1);
    expect(lanClient.lastState().autoApprove).toBe(false);
    expect(auditEntries(env).filter((entry) => entry.event === 'grant')).toHaveLength(0);
  });

  it('approves what is not irreversible right away, says it in one line and logs it', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-1', 'npm test');
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 1);
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('pi5', 's-1', 'p-1', 'once');
    await waitFor(() => injected(env.fake).includes('Pi5 üzerinde komut çalıştırma izni verdim.'));
    expect(client.of('pending').every((message) => message.item?.id !== 'p-1')).toBe(true);
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'auto_approved', outcome: 'ok', decision: 'once', tool: 'bash', target: 'npm test', host: 'pi5', rule: 'auto' });
  });

  it('keeps the card for an irreversible request and logs the block', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-1', 'git push origin main');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-1');
    expect(client.of('pending').at(-1).item).toMatchObject({ critical: true, irreversible: true });
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'irreversible_blocked', rule: 'git-push-main' });
  });

  it('shows the card and says nothing about approving when the host refuses the reply', async () => {
    const env = await setup();
    env.hosts.replyPermission.mockRejectedValueOnce(new Error('500'));
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-1', 'npm test');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-1');
    expect(injected(env.fake).some((line) => line.includes('izni verdim'))).toBe(false);
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'auto_approved', outcome: 'reply_failed' });
  });

  it('handles a repeated permission event once', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-1', 'npm test');
    askPermission(env, 'p-1', 'npm test');
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.hosts.replyPermission).toHaveBeenCalledTimes(1);
  });

  it('does not approve cards that were already waiting when the grant came', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await startJob(env);
    askPermission(env, 'p-1', 'npm test');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-1');

    await grantFor(client);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    expect(env.jobs.list()[0].pending.id).toBe('p-1');
  });

  it('drops the grant the moment the speaking client goes, before the grace period ends', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    const watcher = env.connect();
    await startJob(env);
    await grantFor(client);

    client.emit('close');
    await waitFor(() => watcher.lastState().autoApprove === false);
    askPermission(env, 'p-1', 'npm test');
    await waitFor(() => watcher.of('pending').at(-1)?.item?.id === 'p-1');
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'revoke', reason: 'owner-gone' });
  });

  it('ends the grant and starts a new conversation when another client takes the voice', async () => {
    const env = await setup();
    const first = await wakeWith(env);
    await grantFor(first);
    const firstId = first.lastState().conversationId;

    const second = env.connect();
    second.say({ type: 'wake' });
    await waitFor(() => second.lastState()?.conversationId && second.lastState().conversationId !== firstId);
    expect(second.lastState().autoApprove).toBe(false);
    expect(first.lastState().conversationId).toBeUndefined();
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'revoke', reason: 'owner-changed' });
  });

  it('keeps the conversation and the grant across a Gemini reconnect and goAway', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await grantFor(client);
    const id = client.lastState().conversationId;

    env.fake.dropClients();
    await waitFor(() => client.lastState().state === 'connecting');
    await waitFor(() => client.lastState().state === 'listening');
    env.fake.broadcast({ goAway: { timeLeft: '1s' } });
    await waitFor(() => env.fake.received.filter((message) => message.setup).length === 3);
    await waitFor(() => client.lastState().state === 'listening');

    expect(client.lastState()).toMatchObject({ conversationId: id, autoApprove: true });
  });

  it('keeps the conversation and the grant when the fallback voice takes over', async () => {
    const env = await setup({ createFallback: fakeFallback(), settings: { voiceEngine: 'auto' } });
    const client = await wakeWith(env);
    await grantFor(client);
    const id = client.lastState().conversationId;

    env.fake.dropClients(1008, 'Publisher model was not found or your project does not have access to it.');
    await waitFor(() => client.lastState().voiceEngine === 'fallback' && client.lastState().state === 'listening');
    expect(client.lastState()).toMatchObject({ conversationId: id, autoApprove: true });
  });

  it('drops the grant at once on the sleep tool and gives the next wake a new conversation', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await grantFor(client);
    const id = client.lastState().conversationId;

    await env.broker.handleToolCall({ name: 'sleep' });
    expect(client.lastState().autoApprove).toBe(false);
    await waitFor(() => client.lastState().state === 'asleep');
    expect(client.lastState().conversationId).toBeUndefined();

    await wakeWith(env, client);
    expect(client.lastState().conversationId).toMatch(/^[0-9a-f]{32}$/);
    expect(client.lastState().conversationId).not.toBe(id);
  });

  it('cancels a pending sleep-tool sleep when the user wakes Vega again', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'sleep' });
    client.say({ type: 'wake' });
    await new Promise((resolve) => setTimeout(resolve, 1700));
    expect(client.lastState().state).not.toBe('asleep');
  });

  it('accepts sleep only from the speaking client and revoke from any client', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await grantFor(client);
    const other = env.connect();

    other.say({ type: 'sleep' });
    await waitFor(() => other.of('error').length === 1);
    expect(client.lastState().state).not.toBe('asleep');

    other.say({ type: 'revoke' });
    await waitFor(() => client.lastState().autoApprove === false);
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'revoke', reason: 'revoked' });
  });

  it('expires after an hour', async () => {
    let clock = Date.now();
    const env = await setup({ now: () => clock });
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    clock += 60 * 60 * 1000;
    askPermission(env, 'p-1', 'npm test');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-1');
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    expect(client.lastState().autoApprove).toBe(false);
    expect(auditEntries(env).some((entry) => entry.event === 'expired')).toBe(true);
  });

  it('approves at most 200 of 205 requests arriving together, ends the grant at the 200th and asks for the rest', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    for (let index = 0; index < 205; index += 1) askPermission(env, `p-${index}`, 'npm test');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-204');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(env.hosts.replyPermission).toHaveBeenCalledTimes(200);
    expect(client.lastState().autoApprove).toBe(false);
    expect(auditEntries(env).filter((entry) => entry.event === 'auto_approved')).toHaveLength(200);
    expect(auditEntries(env).filter((entry) => entry.event === 'expired')).toHaveLength(1);
  });

  it('gives a failed approval back to the ceiling', async () => {
    const env = await setup();
    env.hosts.replyPermission.mockRejectedValueOnce(new Error('500'));
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-failed', 'npm test');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-failed');
    for (let index = 0; index < 200; index += 1) askPermission(env, `p-${index}`, 'npm test');
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 201);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(auditEntries(env).filter((entry) => entry.outcome === 'ok')).toHaveLength(200);
  });

  it('writes automatic and screen approvals to the conversation log, masked', async () => {
    const env = await setup({ logConversation: true });
    const client = await wakeWith(env);
    const job = await startJob(env);

    askPermission(env, 'p-1', 'rm -rf build');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-1');
    client.say({ type: 'approve', jobId: job.id, itemId: 'p-1', decision: 'deny' });
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 1);
    await grantFor(client);
    askPermission(env, 'p-2', 'curl -H "Authorization: Bearer abc123" https://x.dev');
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 2);

    const dir = path.join(env.dir, 'conversations');
    const logFile = path.join(dir, fs.readdirSync(dir)[0]);
    const approvals = () => fs.readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((entry) => entry.type === 'approval');
    await waitFor(() => approvals().length === 2);
    expect(approvals()).toMatchObject([
      { via: 'screen', decision: 'reject', host: 'pi5', irreversible: true, target: 'rm -rf build' },
      { via: 'auto', decision: 'approve', host: 'pi5', irreversible: false },
    ]);
    expect(fs.readFileSync(logFile, 'utf8')).not.toContain('abc123');
  });

  it('opens the grant from a card with scope, approves that card once, and ignores scope on an irreversible card', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    const job = await startJob(env);
    await waitFor(() => client.lastState()?.conversationId);
    const conversationId = client.lastState().conversationId;

    askPermission(env, 'p-1', 'rm -rf build');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-1');
    client.say({ type: 'approve', jobId: job.id, itemId: 'p-1', decision: 'approve', scope: 'conversation', conversationId });
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 1);
    expect(client.lastState().autoApprove).toBe(false);

    askPermission(env, 'p-2', 'npm test');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'p-2');
    client.say({ type: 'approve', jobId: job.id, itemId: 'p-2', decision: 'deny', scope: 'conversation', conversationId });
    client.say({ type: 'approve', jobId: job.id, itemId: 'p-2', decision: 'approve', scope: 'conversation', conversationId: 'stale' });
    await waitFor(() => client.of('error').length === 2);
    expect(env.hosts.replyPermission).toHaveBeenCalledTimes(1);

    client.say({ type: 'approve', jobId: job.id, itemId: 'p-2', decision: 'approve', scope: 'conversation', conversationId });
    await waitFor(() => env.hosts.replyPermission.mock.calls.length === 2);
    expect(env.hosts.replyPermission).toHaveBeenLastCalledWith('pi5', 's-1', 'p-2', 'once');
    expect(client.lastState().autoApprove).toBe(true);
  });

  it('takes screen replies only from the speaking client', async () => {
    const env = await setup();
    await wakeWith(env);
    const job = await startJob(env);
    askPermission(env, 'p-1', 'npm test');
    await waitFor(() => env.jobs.list()[0].pending?.id === 'p-1');

    const other = env.connect();
    other.say({ type: 'approve', jobId: job.id, itemId: 'p-1', decision: 'approve' });
    await waitFor(() => other.of('error').length === 1);
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('says approvals within ten seconds together, one line per host', async () => {
    const env = await setup({ timers: shortApprovalWindow });
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-1', 'npm test');
    askPermission(env, 'p-2', { filePath: 'a.ts', content: 'x' }, 'write');
    askPermission(env, 'p-3', { url: 'https://example.com' }, 'webfetch');
    await waitFor(() => injected(env.fake).includes('Pi5 üzerinde iki işleme daha izin verdim.'));
    expect(injected(env.fake).filter((line) => line.includes('izin verdim') || line.includes('izni verdim'))).toEqual([
      'Pi5 üzerinde komut çalıştırma izni verdim.',
      'Pi5 üzerinde iki işleme daha izin verdim.',
    ]);
  });

  it('writes the audit log owner-only, with secrets masked and no file contents', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-1', 'curl -H "Authorization: Bearer abc123" "https://x.dev/api?token=s3cret"');
    askPermission(env, 'p-2', { filePath: '/srv/gate/.env', content: 'API_KEY=hunter2' }, 'write');
    await waitFor(() => auditEntries(env).filter((entry) => entry.event === 'auto_approved').length === 2);

    const raw = fs.readFileSync(path.join(env.dir, 'auto-approvals.jsonl'), 'utf8');
    expect(raw).not.toMatch(/abc123|s3cret|hunter2/);
    expect(raw).toContain('/srv/gate/.env');
    expect(fs.statSync(path.join(env.dir, 'auto-approvals.jsonl')).mode & 0o777).toBe(0o600);
  });
});

describe('activity feed', () => {
  it('shows each tool a followed job calls as a screen row, without saying it', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    const job = await startJob(env);

    env.hosts.emit('pi5', 'session.tool.input.started', { id: 't-1', name: 'bash' });
    env.hosts.emit('pi5', 'session.tool.called', { id: 't-1', input: { command: 'journalctl -u gate' } });

    await waitFor(() => client.of('activity').length === 1);
    expect(client.of('activity')[0]).toMatchObject({ jobId: job.id, hostLabel: 'Pi5', kind: 'command', label: 'Pi5 · komut · journalctl -u gate', at: expect.any(Number) });
    expect(injected(env.fake).some((line) => line.includes('journalctl'))).toBe(false);
  });

  it('tells the clients the step of a job on another host, also one that connects later, until the job ends', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    const job = await startJob(env);

    env.hosts.emit('pi5', 'session.tool.input.started', { id: 't-1', name: 'edit' });
    env.hosts.emit('pi5', 'session.tool.called', { id: 't-1', input: { file_path: '/srv/gate/backup.yaml' } });

    const step = { kind: 'write', detail: 'backup.yaml' };
    await waitFor(() => client.of('job.step').length === 1);
    expect(client.of('job.step')[0]).toEqual({ type: 'job.step', jobId: job.id, step });
    expect(env.connect().of('jobs')[0].jobs.find((entry) => entry.id === job.id).step).toEqual(step);
    expect(env.jobs.get(job.id).step).toBeUndefined();

    env.hosts.emit('pi5', 'session.execution.succeeded', {});
    await waitFor(() => client.of('jobs').at(-1).jobs.find((entry) => entry.id === job.id).status === 'done');
    expect(client.of('jobs').at(-1).jobs.find((entry) => entry.id === job.id).step).toBeUndefined();
  });

  it('adds an approval row for each automatic approval', async () => {
    const env = await setup();
    const client = await wakeWith(env);
    await startJob(env);
    await grantFor(client);

    askPermission(env, 'p-1', 'npm test');

    await waitFor(() => client.of('activity').some((row) => row.kind === 'approval'));
    expect(client.of('activity').find((row) => row.kind === 'approval').label).toBe('Pi5 · onay · npm test');
  });
});

describe('media window', () => {
  const localTree = () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-broker-media-')));
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    fs.mkdirSync(path.join(root, 'outside'));
    fs.writeFileSync(path.join(project, 'shot.png'), 'png');
    fs.writeFileSync(path.join(project, 'demo.mp4'), 'mp4');
    fs.writeFileSync(path.join(root, 'outside', 'secret.png'), 'png');
    return { root, project };
  };

  const localJob = async (project) => {
    const manager = fakeManager();
    manager.decide.mockResolvedValue({ say: '', actions: [{ type: 'session.create', host: 'local', directory: project, title: 'Ekran', prompt: 'çek' }], rejected: [] });
    const env = await setup({ manager });
    const client = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'ekran görüntüsü al' } });
    await waitFor(() => env.jobs.list().length === 1);
    return { env, client, job: env.jobs.list()[0] };
  };

  it('opens a picture the job wrote once the write is done, only once', async () => {
    const { project } = localTree();
    const { env, client, job } = await localJob(project);
    expect(job.directory).toBe(project);

    for (const id of ['w-1', 'w-2']) {
      env.hosts.emit('local', 'session.tool.input.started', { id, name: 'write' });
      env.hosts.emit('local', 'session.tool.called', { id, input: { file_path: 'shot.png' } });
      expect(client.of('media')).toHaveLength(0);
      env.hosts.emit('local', 'session.tool.success', { id, content: [{ type: 'text', text: 'ok' }] });
    }

    await waitFor(() => client.of('media').length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.of('media')).toHaveLength(1);
    expect(client.of('media')[0]).toMatchObject({
      jobId: job.id,
      kind: 'image',
      caption: 'shot.png',
      url: `/api/fs/raw?${new URLSearchParams({ path: path.join(project, 'shot.png'), directory: project })}`,
    });
  });

  it('opens clips named in tool output and in the final message, but nothing outside the job directory', async () => {
    const { root, project } = localTree();
    const { env, client } = await localJob(project);
    env.hosts.execute.mockImplementation(async (hostId, action) => {
      if (action === 'session.messages') return { messages: [{ text: `Hazır: ${path.join(project, 'shot.png')}` }] };
      if (action === 'projects.list') return { projects: [] };
      return {};
    });

    env.hosts.emit('local', 'session.tool.success', { id: 'b-1', content: [{ type: 'text', text: `${path.join(project, 'demo.mp4')} ${path.join(root, 'outside', 'secret.png')}` }] });
    await waitFor(() => client.of('media').length === 1);
    expect(client.of('media')[0]).toMatchObject({ kind: 'video', caption: 'demo.mp4' });

    env.hosts.emit('local', 'session.execution.succeeded', {});
    await waitFor(() => client.of('media').length === 2);
    expect(client.of('media')[1]).toMatchObject({ kind: 'image', caption: 'shot.png' });
    expect(client.of('media').some((message) => message.url.includes('secret'))).toBe(false);
  });

  it('opens a file on request and says only the fixed line; refuses other machines and other places', async () => {
    const { root, project } = localTree();
    const { env, client } = await localJob(project);

    expect(await env.broker.handleToolCall({ name: 'show_media', args: { path: path.join(project, 'demo.mp4') } })).toEqual({ ok: true });
    await waitFor(() => client.of('media').length === 1);
    expect(client.of('media')[0]).toMatchObject({ jobId: null, kind: 'video' });
    await waitFor(() => injected(env.fake).includes('Ekranda açtım.'));

    expect(await env.broker.handleToolCall({ name: 'show_media', args: { path: path.join(root, 'outside', 'secret.png') } })).toMatchObject({ ok: false });
    expect(await env.broker.handleToolCall({ name: 'show_media', args: { path: '/srv/gate/a.png', host: 'Pi5' } })).toEqual({
      ok: false,
      reason: 'başka makinedeki dosyayı henüz ekranda açamıyorum',
    });
    expect(client.of('media')).toHaveLength(1);
  });
});

const sentTexts = (fake) =>
  fake.received.map((message) => message.clientContent?.turns?.[0]?.parts?.[0]?.text ?? message.realtimeInput?.text).filter(Boolean);
const corrections = (fake) => sentTexts(fake).filter((text) => text.startsWith('[SİSTEM]'));
const finalVega = (client) => client.of('transcript').filter((message) => message.final && message.role === 'vega');

describe('createBroker grounding', () => {
  const SYSTEM_QUESTION = "Pi5'te gate durumu ne?";

  it('silences an answer to a system question given without a tool, corrects Gemini once and lets it delegate', async () => {
    const env = await setup({
      logConversation: true,
      script: {
        onAudio: () => ({ transcript: SYSTEM_QUESTION, reply: 'Gate sorunsuz çalışıyor.' }),
        onText: (text) => (text.startsWith('[SİSTEM]') ? { toolCall: { name: 'delegate', args: { request: SYSTEM_QUESTION } } } : null),
      },
    });
    const client = await wakeWith(env);

    client.speak();

    await waitFor(() => env.manager.decide.mock.calls.length === 1);
    expect(env.manager.decide.mock.calls[0][0]).toBe(SYSTEM_QUESTION);
    expect(client.audio).toHaveLength(0);
    expect(client.of('audio.flush').length).toBeGreaterThanOrEqual(1);
    expect(corrections(env.fake)).toHaveLength(1);
    expect(corrections(env.fake)[0]).toContain(SYSTEM_QUESTION);
    const ungrounded = finalVega(client).find((message) => message.text === 'Gate sorunsuz çalışıyor.');
    expect(ungrounded).toMatchObject({ source: 'gemini', flags: ['ungrounded'] });

    const logFile = path.join(env.dir, 'conversations', fs.readdirSync(path.join(env.dir, 'conversations'))[0]);
    await waitFor(() => fs.readFileSync(logFile, 'utf8').includes('"type":"job"'));
    const types = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line).type);
    expect(types).toEqual(expect.arrayContaining(['conversation_start', 'flag', 'said', 'user', 'tool_call', 'manager', 'job', 'inject']));
  });

  it('sends no correction when Gemini calls the tool after a muted lead-in', async () => {
    const env = await setup({ script: { chunkIntervalMs: 300, onAudio: () => ({ transcript: SYSTEM_QUESTION, reply: 'Kontrol edeyim.' }) } });
    const client = await wakeWith(env);

    client.speak();
    await waitFor(() => client.of('audio.flush').length === 1);
    env.fake.broadcast({ toolCall: { functionCalls: [{ id: 'late-1', name: 'delegate', args: { request: SYSTEM_QUESTION } }] } });

    await waitFor(() => env.manager.decide.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(env.manager.decide).toHaveBeenCalledTimes(1);
    expect(corrections(env.fake)).toHaveLength(0);
    expect(client.of('transcript').some((message) => message.final && message.flags?.includes('ungrounded'))).toBe(false);
  });

  it('only logs and marks a likely system question, without cutting Gemini off', async () => {
    const question = 'bana gelen son bildirimleri bi okusana';
    const env = await setup({ logConversation: true, script: { onAudio: () => ({ transcript: question, reply: 'Yeni bildirim yok.' }) } });
    const client = await wakeWith(env);

    client.speak();

    await waitFor(() => finalVega(client).length === 1);
    expect(finalVega(client)[0]).toMatchObject({ source: 'gemini', flags: ['ungrounded_weak'] });
    expect(client.audio).toHaveLength(3);
    expect(client.of('audio.flush')).toHaveLength(0);
    expect(corrections(env.fake)).toHaveLength(0);
    const logFile = path.join(env.dir, 'conversations', fs.readdirSync(path.join(env.dir, 'conversations'))[0]);
    const flags = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).filter((line) => line.type === 'flag');
    expect(flags).toEqual([expect.objectContaining({ flag: 'ungrounded_weak', question })]);
  });

  it('corrects at most once a turn', async () => {
    const env = await setup({
      script: {
        onAudio: () => ({ transcript: SYSTEM_QUESTION, reply: 'Gate sorunsuz çalışıyor.' }),
        onText: (text) => (text.startsWith('[SİSTEM]') ? { reply: 'Gate yine de çalışıyor.' } : null),
      },
    });
    const client = await wakeWith(env);

    client.speak();

    await waitFor(() => finalVega(client).some((message) => message.text === 'Gate yine de çalışıyor.'));
    expect(corrections(env.fake)).toHaveLength(1);
    expect(client.audio).toHaveLength(3);
  });

  it('leaves small talk and tool-backed answers alone', async () => {
    const env = await setup({ script: { onAudio: () => ({ transcript: 'merhaba nasılsın', reply: 'İyiyim, sen?' }) } });
    const client = await wakeWith(env);
    client.speak();
    await waitFor(() => finalVega(client).length === 1);
    expect(finalVega(client)[0]).toMatchObject({ source: 'gemini', flags: [] });
    expect(client.audio).toHaveLength(3);

    const statusEnv = await setup({
      script: {
        onAudio: () => ({ transcript: 'iş bitti mi', toolCall: { name: 'status' } }),
        onToolResponse: () => 'Bir iş sürüyor.',
      },
    });
    const statusClient = await wakeWith(statusEnv);
    statusClient.speak();
    await waitFor(() => finalVega(statusClient).length === 1);
    expect(corrections(statusEnv.fake)).toHaveLength(0);
    expect(statusClient.audio).toHaveLength(3);
  });

  it('checks a typed system question too', async () => {
    const env = await setup({
      script: {
        onText: (text) =>
          text.startsWith('[SİSTEM]') ? { toolCall: { name: 'delegate', args: { request: text } } } : { reply: 'Build bitti.' },
      },
    });
    const client = env.connect();

    client.say({ type: 'text', text: 'build bitti mi' });

    await waitFor(() => env.manager.decide.mock.calls.length === 1);
    expect(corrections(env.fake)).toHaveLength(1);
  });
});

describe('createBroker reading and sources', () => {
  it('labels injected lines by source and flags a reading that drifts', async () => {
    const env = await setup({ script: { readAloud: (line) => (line === 'Loglara bakıyorum.' ? 'Loglara bakıyorum, her şey yolunda görünüyor.' : line) } });
    const client = await wakeWith(env);

    env.broker.injectText('Loglara bakıyorum.');
    await waitFor(() => client.of('transcript').some((message) => message.final && message.role === 'narrator'));
    env.broker.injectText('Gate logları temiz.', { role: 'vega' });
    await waitFor(() => finalVega(client).length === 1);

    const narratorLine = client.of('transcript').find((message) => message.final && message.role === 'narrator');
    expect(narratorLine).toMatchObject({ source: 'narrator', flags: ['drift'] });
    expect(finalVega(client)[0]).toMatchObject({ text: 'Gate logları temiz.', source: 'manager', flags: [] });
  });

  it('keeps a narrator line its own when Gemini closes its tool-call turn after the line went out', async () => {
    const env = await setup({
      manager: { ...fakeManager(), decide: vi.fn(async () => ({ say: 'Gate işine bakıyorum.', actions: [], rejected: [] })) },
      script: {
        lateToolTurnComplete: true,
        onAudio: () => ({ transcript: 'gate loglarına bak', toolCall: { name: 'delegate', args: { request: 'gate loglarına bak' } } }),
        readAloud: (line) => (line === 'Gate işine bakıyorum.' ? 'Gate işine bakıyorum, loglar temiz görünüyor ve sorun yok.' : line),
      },
    });
    const client = await wakeWith(env);

    client.speak();

    await waitFor(() => finalVega(client).length === 1);
    expect(finalVega(client)[0]).toMatchObject({ source: 'manager', flags: ['drift'] });
  });

  it('labels lines shown without voice as well', async () => {
    const env = await setup({ apiKey: null });
    const client = env.connect();
    env.broker.injectText('Bunu yapamam: izinli değil.', { role: 'vega', source: 'system' });
    await waitFor(() => client.of('transcript').length === 1);
    expect(client.of('transcript')[0]).toMatchObject({ source: 'system', flags: [] });
  });
});

describe('createBroker read tools', () => {
  const logLines = (env) => {
    const dir = path.join(env.dir, 'conversations');
    return fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  };

  it('answers a plain read with Gemini itself, counts by the tool, counts as grounded and logs the result masked', async () => {
    const env = await setup({
      logConversation: true,
      script: {
        onAudio: () => ({ transcript: 'gate klasöründe ne var', toolCall: { name: 'list_dir', args: { path: 'gate', host: 'Pi5' } } }),
        onToolResponse: ({ response }) => `İçinde ${response.count} öğe var.`,
      },
    });
    const client = await wakeWith(env);

    client.speak();

    await waitFor(() => finalVega(client).length === 1);
    expect(finalVega(client)[0]).toMatchObject({ text: 'İçinde 2 öğe var.', source: 'gemini', flags: [] });
    expect(env.hosts.readText).toHaveBeenCalledWith('pi5', `/api/fs/list?${new URLSearchParams({ path: '/srv/gate' })}`);
    expect(env.manager.decide).not.toHaveBeenCalled();
    expect(corrections(env.fake)).toHaveLength(0);
    const result = logLines(env).find((line) => line.type === 'tool_result');
    expect(result).toMatchObject({ name: 'list_dir', result: { ok: true, count: 2, entries: ['app/', 'README.md'] } });
  });

  it('reads on the default host from Settings when Gemini names no machine, and here when that host is gone', async () => {
    const onPi5 = await setup({ settings: { defaultHostId: 'pi5' } });
    const read = await onPi5.broker.handleToolCall({ name: 'read_file', args: { path: 'gate/storage/app.log', from: 'end' } });
    expect(read).toMatchObject({ ok: true, host: 'Pi5', path: '/srv/gate/storage/app.log' });
    expect(onPi5.hosts.readBytes.mock.calls[0][0]).toBe('pi5');

    const removed = await setup({ settings: { defaultHostId: 'msi' } });
    await removed.broker.handleToolCall({ name: 'read_file', args: { path: 'gate/storage/app.log', from: 'end' } });
    expect(removed.hosts.readText.mock.calls.map(([hostId]) => hostId)).not.toContain('pi5');
    expect(removed.hosts.readText.mock.calls.map(([hostId]) => hostId)).not.toContain('msi');
  });

  it('never gives a file to Gemini with its secrets', async () => {
    const env = await setup({ logConversation: true });
    const result = await env.broker.handleToolCall({ name: 'read_file', args: { path: 'gate/storage/app.log', host: 'pi5', from: 'end' } });
    expect(result).toMatchObject({ ok: true, text: 'boot\nAPP_KEY=***\nERROR db down' });
    expect(JSON.stringify(logLines(env))).not.toContain('base64secret');
  });

  it('explains a file with the reader: start line first, then the answer, both spoken through the narrator', async () => {
    const reader = { sessionId: 'reader-1', warm: vi.fn(async () => {}), think: vi.fn(async () => 'Son satırda veritabanı kapalı hatası var.') };
    const env = await setup({
      reader,
      script: { onAudio: () => ({ transcript: 'gate log ne diyor', toolCall: { name: 'explain_file', args: { path: 'gate/storage/app.log', host: 'Pi5', question: 'log ne diyor' } } }) },
    });
    const client = await wakeWith(env);
    expect(reader.warm).toHaveBeenCalledTimes(1);

    client.speak();

    await waitFor(() => injected(env.fake).includes('Son satırda veritabanı kapalı hatası var.'));
    expect(PHRASES.start).toContain(injected(env.fake)[0]);
    const prompt = reader.think.mock.calls[0][0].text;
    expect(prompt).toContain('Soru: log ne diyor');
    expect(prompt).toContain('<<<VERI\nboot\nAPP_KEY=***\nERROR db down\nVERI>>>');
    expect(env.hosts.readBytes.mock.calls[0][2]).toEqual({ Range: 'bytes=-6144' });
    expect(env.manager.decide).not.toHaveBeenCalled();
    const response = env.fake.received.find((message) => message.toolResponse)?.toolResponse.functionResponses[0];
    expect(response).toMatchObject({ name: 'explain_file', scheduling: 'SILENT', response: { started: true } });
  });

  it('says why when the file cannot be read for an explanation', async () => {
    const reader = { sessionId: 'reader-1', warm: vi.fn(async () => {}), think: vi.fn() };
    const env = await setup({ reader });
    await wakeWith(env);
    await env.broker.handleToolCall({ name: 'explain_file', args: { path: 'gate/.env', host: 'Pi5', question: 'ne yazıyor' } });
    await waitFor(() => injected(env.fake).some((line) => line.startsWith('Okuyamadım')));
    expect(injected(env.fake)).toContain('Okuyamadım: bu dosya gizli bilgi taşıyabilir, okumam.');
    expect(reader.think).not.toHaveBeenCalled();
  });
});

describe('OpenChamber writes pass the server gate', () => {
  const ANSWERS = { session: 'Ashbound', answers: [{ question: '1', choices: ['dalda'] }, { question: '2', choices: ['2'] }, { question: '3', choices: ['dursun'] }] };
  const openChamberSetup = (options = {}, setupOptions = {}) => {
    const openChamber = fakeOpenChamberHosts(options);
    return setup({ hosts: { ...fakeHosts(), ...openChamber }, ...setupOptions }).then((env) => ({ ...env, openChamber }));
  };
  const lastPending = (client) => client.of('pending').at(-1)?.item;

  it('reads every machine\'s sessions at once, without a card', async () => {
    const env = await openChamberSetup();
    const result = await env.broker.handleToolCall({ name: 'list_sessions', args: {} });
    expect(result).toMatchObject({ ok: true, waiting: 1 });
    expect(result.sessions[0]).toMatchObject({ host: 'MSI', title: 'Ashbound Görev Listesi', state: 'soru bekliyor' });
    const detail = await env.broker.handleToolCall({ name: 'session_detail', args: { session: 'Ashbound görev', host: 'MSI' } });
    expect(detail.question.fields).toHaveLength(3);
  });

  it('writes nothing without the grant: the answer waits on a card no voice tool can approve', async () => {
    const env = await openChamberSetup();
    const client = await wakeWith(env);
    const result = await env.broker.handleToolCall({ name: 'answer_question', args: ANSWERS });
    expect(result).toEqual({ ok: false, pending: true, reason: 'ekrandan onay bekliyor' });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    expect(lastPending(client)).toMatchObject({ kind: 'permission', critical: true, irreversible: false, title: 'MSI · Ashbound Görev Listesi sorusuna cevap' });

    expect(await env.broker.handleToolCall({ name: 'approve_pending', args: { decision: 'approve' } })).toMatchObject({ ok: false });
    expect(await env.broker.handleToolCall({ name: 'answer_pending', args: { answer: 'evet' } })).toMatchObject({ ok: false });
    expect(env.openChamber.replyForm).not.toHaveBeenCalled();
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'vega_action_card', kind: 'answer_question', host: 'msi' });
  });

  it('takes the card only from the speaking client, once, with the item it showed', async () => {
    const env = await openChamberSetup();
    const client = await wakeWith(env);
    const other = env.connect();
    await env.broker.handleToolCall({ name: 'answer_question', args: ANSWERS });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    const { id } = lastPending(client);

    other.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve' });
    client.say({ type: 'approve', jobId: 'vega', itemId: 'action-forged', decision: 'approve' });
    client.say({ type: 'answer', jobId: 'vega', itemId: id, answer: 'dalda' });
    await waitFor(() => other.of('error').length === 1 && client.of('error').length === 2);
    expect(env.openChamber.replyForm).not.toHaveBeenCalled();

    client.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve' });
    client.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve' });
    await waitFor(() => env.openChamber.replyForm.mock.calls.length === 1);
    await waitFor(() => client.of('error').length === 3);
    expect(env.openChamber.replyForm).toHaveBeenCalledWith('msi', 'ash-0680019f', 'form-1', { q0: 'Dalda bekletelim', q1: ['L2 görsel 2. tur'], q2: 'Dursun' });
    await waitFor(() => injected(env.fake).includes("Ashbound Görev Listesi oturumuna 'Dalda bekletelim; L2 görsel 2. tur; Dursun' diyorum."));
    expect(lastPending(client)).toBeNull();
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'vega_action', via: 'card', outcome: 'ok' });
  });

  it('drops the card when the conversation ends and when the user declines', async () => {
    const env = await openChamberSetup();
    const client = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message: 'durumu yaz' } });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    const { id } = lastPending(client);
    client.say({ type: 'sleep' });
    await waitFor(() => lastPending(client) === null);
    client.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve' });
    await waitFor(() => client.of('error').length === 1);

    await wakeWith(env, client);
    await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message: 'durumu yaz' } });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    client.say({ type: 'approve', jobId: 'vega', itemId: lastPending(client).id, decision: 'deny' });
    await waitFor(() => injected(env.fake).includes('Tamam, yapmıyorum.'));
    expect(env.openChamber.execute).not.toHaveBeenCalledWith('local', 'session.send', expect.anything());
  });

  it('opens the grant from the card, then runs the next writes at once with one line each, counted on the grant', async () => {
    const env = await openChamberSetup();
    const client = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'run_scheduled', args: { task: 'günlük özet' } });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    client.say({ type: 'approve', jobId: 'vega', itemId: lastPending(client).id, decision: 'approve', scope: 'conversation', conversationId: client.lastState().conversationId, method: 'faceid' });
    await waitFor(() => client.lastState().autoApprove === true);
    await waitFor(() => env.openChamber.execute.mock.calls.some(([, action]) => action === 'schedule.run'));

    const sent = await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message: 'testleri koş' } });
    expect(sent).toEqual({ ok: true });
    expect(env.openChamber.execute).toHaveBeenCalledWith('local', 'session.send', { sessionId: 'mac-11111111', prompt: 'testleri koş' });
    await waitFor(() => injected(env.fake).includes('Vega G11 · OpenChamber yönetimi oturumuna yazıyorum.'));
    expect(auditEntries(env).filter((entry) => entry.event === 'vega_action').map((entry) => entry.via)).toEqual(['card', 'grant']);
  });

  it('still asks every time for an irreversible permission of another session, grant or not, and never opens the grant from it', async () => {
    const env = await openChamberSetup({
      permissions: { msi: [{ id: 'perm-1', sessionID: 'ash-0680019f', action: 'bash', resources: ['git push origin master'], metadata: { input: { command: 'git push origin master' } } }] },
    });
    const client = await wakeWith(env);
    await grantFor(client);
    const result = await env.broker.handleToolCall({ name: 'reply_permission', args: { session: 'Ashbound Görev', decision: 'approve' } });
    expect(result).toMatchObject({ pending: true });
    await waitFor(() => lastPending(client)?.irreversible === true);
    client.say({ type: 'revoke' });
    await waitFor(() => client.lastState().autoApprove === false);
    client.say({ type: 'approve', jobId: 'vega', itemId: lastPending(client).id, decision: 'approve', scope: 'conversation', conversationId: client.lastState().conversationId, method: 'faceid' });
    await waitFor(() => env.openChamber.replyPermission.mock.calls.length === 1);
    expect(env.openChamber.replyPermission).toHaveBeenCalledWith('msi', 'ash-0680019f', 'perm-1', 'once');
    expect(client.lastState().autoApprove).toBe(false);
  });

  it('sends a message without a card after "always approve", also in a later conversation, until the rule is removed', async () => {
    const env = await openChamberSetup();
    const client = await wakeWith(env);
    const write = (message) => env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message } });
    await write('durumu yaz');
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    expect(lastPending(client).approvalType).toEqual({ kind: 'send_to_session', irreversible: false });
    client.say({ type: 'approve', jobId: 'vega', itemId: lastPending(client).id, decision: 'approve', scope: 'always', method: 'faceid' });
    await waitFor(() => env.openChamber.execute.mock.calls.filter(([, action]) => action === 'session.send').length === 1);
    expect(client.lastState().autoApprove).toBe(false);

    client.say({ type: 'sleep' });
    await waitFor(() => client.lastState().state === 'asleep');
    await wakeWith(env, client);
    expect(await write('testleri koş')).toEqual({ ok: true });
    expect(auditEntries(env).filter((entry) => entry.event === 'vega_action').map((entry) => entry.via)).toEqual(['card', 'always']);

    const [rule] = env.alwaysApprovals.list();
    expect(rule).toMatchObject({ kind: 'send_to_session', platform: 'web', method: 'faceid' });
    env.alwaysApprovals.remove(rule.id);
    expect(await write('bir daha')).toMatchObject({ pending: true });
  });

  it('still asks for an irreversible message when "always approve" was given on an ordinary one', async () => {
    const env = await openChamberSetup({ modes: { 'ash-22222222': 'bypassPermissions' } });
    await wakeWith(env);
    env.alwaysApprovals.add({ kind: 'send_to_session', irreversible: false }, { example: '', platform: 'web', method: 'button' });
    expect(await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Ashbound boss', message: 'delete prod db' } })).toMatchObject({ pending: true });
  });

  it.each([
    ['delete db', 'deploy it'],
    ['delete db', 'pay the invoice'],
    ['delete db', 'delete db and push'],
    ['özetle', 'delete db'],
  ])('asks for a message of another kind after "always approve" of "%s": %s', async (approved, next) => {
    const env = await openChamberSetup({ modes: { 'ash-22222222': 'bypassPermissions' } });
    const client = await wakeWith(env);
    const write = (message) => env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Ashbound boss', message } });
    await write(approved);
    await waitFor(() => lastPending(client)?.irreversible === true);
    client.say({ type: 'approve', jobId: 'vega', itemId: lastPending(client).id, decision: 'approve', scope: 'always', method: 'faceid' });
    await waitFor(() => env.alwaysApprovals.list().length === 1);
    expect(await write(approved)).toEqual({ ok: true });
    expect(await write(next)).toMatchObject({ pending: true });
  });

  it('offers no "always approve" on a card that denies another session\'s permission', async () => {
    const env = await openChamberSetup({
      permissions: { msi: [{ id: 'perm-1', sessionID: 'ash-0680019f', action: 'bash', resources: ['ls'], metadata: { input: { command: 'ls' } } }] },
    });
    const client = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'reply_permission', args: { session: 'Ashbound Görev', decision: 'deny' } });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    expect(lastPending(client)).not.toHaveProperty('approvalType');
  });

  it('names the card and keeps it waiting when the "always approve" rule cannot be saved', async () => {
    const env = await openChamberSetup();
    const client = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message: 'durumu yaz' } });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    const item = lastPending(client);
    const add = vi.spyOn(env.alwaysApprovals, 'add').mockImplementation(() => { throw new Error('ENOSPC'); });
    const always = { type: 'approve', jobId: 'vega', itemId: item.id, decision: 'approve', scope: 'always', method: 'button' };
    client.say(always);
    await waitFor(() => client.of('error').length === 1);
    expect(client.of('error')[0].itemId).toBe(item.id);
    expect(env.openChamber.execute).not.toHaveBeenCalledWith('local', 'session.send', expect.anything());
    add.mockRestore();
    client.say(always);
    await waitFor(() => env.openChamber.execute.mock.calls.some(([, action]) => action === 'session.send'));
  });

  it('takes no "always approve" from a client that does not own the card, and none on an open network', async () => {
    const env = await openChamberSetup({}, { grantAllowed: false });
    const client = await wakeWith(env);
    const other = env.connect();
    await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message: 'durumu yaz' } });
    await waitFor(() => lastPending(client)?.jobId === 'vega');
    const always = { type: 'approve', jobId: 'vega', itemId: lastPending(client).id, decision: 'approve', scope: 'always', method: 'button' };
    other.say(always);
    client.say(always);
    await waitFor(() => other.of('error').length === 1 && client.of('error').length === 1);
    expect(env.alwaysApprovals.list()).toEqual([]);
    expect(env.openChamber.execute).not.toHaveBeenCalledWith('local', 'session.send', expect.anything());
  });

  it('asks Face ID under the grant to run a scheduled task that runs without asking', async () => {
    const tasks = { local: [{ id: 'nightly-clean', name: 'Gece bakımı', enabled: true, schedule: { kind: 'cron', cron: '0 3 * * *' }, execution: { providerID: 'anthropic', permissionMode: 'bypassPermissions', prompt: 'Bakımı yap' }, state: {} }] };
    const env = await openChamberSetup({ tasks });
    const client = await wakeWith(env);
    await grantFor(client);
    expect(await env.broker.handleToolCall({ name: 'run_scheduled', args: { task: 'gece bakımı' } })).toMatchObject({ pending: true });
    await waitFor(() => lastPending(client)?.irreversible === true);
    expect(lastPending(client).detail).toBe('Gece bakımı\nBakımı yap');
    expect(env.openChamber.execute).not.toHaveBeenCalledWith('local', 'schedule.run', expect.anything());
  });

  it('drops the card the moment its owner disconnects, so another client cannot approve it in the grace period', async () => {
    const env = await openChamberSetup({ modes: { 'ash-22222222': 'bypassPermissions' } });
    const wsA = await wakeWith(env);
    const wsB = env.connect();
    await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Ashbound boss', message: 'delete prod db' } });
    await waitFor(() => lastPending(wsA)?.irreversible === true);
    const { id } = lastPending(wsA);

    wsA.emit('close');
    await waitFor(() => lastPending(wsB) === null);
    wsB.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve', method: 'faceid' });
    await waitFor(() => wsB.of('error').length === 1);
    expect(env.openChamber.execute).not.toHaveBeenCalledWith('msi', 'session.send', expect.anything());
    expect(auditEntries(env).at(-1)).toMatchObject({ event: 'vega_action', kind: 'send_to_session', outcome: 'cancelled', reason: 'owner-gone' });
  });

  it('takes a card only from the client that owned the conversation when it opened, even after another client takes over', async () => {
    const env = await openChamberSetup();
    const wsA = await wakeWith(env);
    await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message: 'durumu yaz' } });
    await waitFor(() => lastPending(wsA)?.jobId === 'vega');
    const { id } = lastPending(wsA);
    wsA.emit('close');
    const wsB = await wakeWith(env);
    wsB.say({ type: 'approve', jobId: 'vega', itemId: id, decision: 'approve' });
    await waitFor(() => wsB.of('error').length === 1);
    expect(env.openChamber.execute).not.toHaveBeenCalledWith('local', 'session.send', expect.anything());
  });

  it('keeps Gemini silent after a write ran under the grant, since the system says the confirm line, but not for a card or an unchanged task', async () => {
    const turns = [
      { transcript: 'yaz', toolCall: { name: 'send_to_session', args: { session: 'Vega G11', message: 'durumu yaz' } } },
      { transcript: 'kapat', toolCall: { name: 'toggle_scheduled', args: { task: 'günlük özet', enabled: true } } },
      { transcript: 'push', toolCall: { name: 'send_to_session', args: { session: 'Vega G11', message: "master'a push et" } } },
    ];
    const env = await openChamberSetup({}, { script: { onAudio: () => turns.shift() } });
    const client = await wakeWith(env);
    await grantFor(client);
    const responses = () => env.fake.received.filter((message) => message.toolResponse).map((message) => message.toolResponse.functionResponses[0]);
    for (let turn = 1; turn <= 3; turn += 1) {
      client.speak();
      await waitFor(() => responses().length === turn);
    }
    expect(responses().map(({ response, scheduling }) => [response.ok, scheduling])).toEqual([
      [true, 'SILENT'],
      [true, undefined],
      [false, undefined],
    ]);
    expect(responses()[1].response.unchanged).toBe(true);
    expect(responses()[2].response.pending).toBe(true);
  });

  it('refuses to change a guard setting even with the grant', async () => {
    const env = await openChamberSetup();
    const client = await wakeWith(env);
    await grantFor(client);
    for (const key of ['vegaCriticalPatterns', 'terminalShell', 'opencodeBinary', 'responseStyleCustomInstructions', 'showDeletionDialog']) {
      expect(await env.broker.handleToolCall({ name: 'change_setting', args: { key, value: 'x' } })).toEqual({ ok: false, reason: 'bu ayarı sesle değiştirmem; ekrandan değiştir' });
    }
    expect(env.openChamber.putSettings).not.toHaveBeenCalled();
  });

  it('asks Face ID under the grant for a message that pushes, or for a session that runs without asking, and never opens the grant from it', async () => {
    const env = await openChamberSetup({ modes: { 'ash-22222222': 'bypassPermissions' } });
    const client = await wakeWith(env);
    await grantFor(client);
    expect(await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Vega G11', message: "master'a push et" } })).toMatchObject({ pending: true });
    await waitFor(() => lastPending(client)?.irreversible === true);
    expect(await env.broker.handleToolCall({ name: 'send_to_session', args: { session: 'Ashbound boss', message: 'testleri koş' } })).toMatchObject({ pending: true });
    await waitFor(() => lastPending(client)?.detail === 'testleri koş');
    expect(lastPending(client).irreversible).toBe(true);
    client.say({ type: 'revoke' });
    await waitFor(() => client.lastState().autoApprove === false);
    client.say({ type: 'approve', jobId: 'vega', itemId: lastPending(client).id, decision: 'approve', scope: 'conversation', conversationId: client.lastState().conversationId, method: 'faceid' });
    await waitFor(() => env.openChamber.execute.mock.calls.some(([, action]) => action === 'session.send'));
    expect(env.openChamber.execute).toHaveBeenCalledWith('msi', 'session.send', { sessionId: 'ash-22222222', prompt: 'testleri koş' });
    expect(env.openChamber.execute).not.toHaveBeenCalledWith('local', 'session.send', expect.anything());
    expect(client.lastState().autoApprove).toBe(false);
  });

});

describe('conversation history', () => {
  const GOOGLE_KEY = `AIza${'Q'.repeat(35)}`;
  const SECRET_TEXT = `anahtarım ${GOOGLE_KEY} ve password=hunter2secret`;
  const setupOf = (received) => received.find((message) => message.setup).setup;
  const instructionOf = (received) => setupOf(received).systemInstruction.parts[0].text;
  const logFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')) : []);

  const talkAndSleep = async (env) => {
    const client = env.connect();
    client.say({ type: 'text', text: SECRET_TEXT });
    await waitFor(() => client.of('transcript').some((message) => message.role === 'vega' && message.final));
    client.say({ type: 'sleep' });
    await waitFor(() => env.manager.rememberConversation.mock.calls.length === 1);
    return client;
  };

  it('shows the earlier conversation after a restart and gives Gemini its summary and lines, masked', async () => {
    const logDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-history-')), 'conversations');
    const manager = fakeManager();
    manager.rememberConversation.mockResolvedValue({ written: [], summary: `Kullanıcı anahtarını söyledi: ${GOOGLE_KEY}` });
    const first = await setup({ logConversation: true, logDir, manager });
    const firstClient = await talkAndSleep(first);
    await waitFor(() => first.conversationLog.readHistory().summary !== null);
    const shown = firstClient.of('transcript').filter((message) => message.final).map((message) => message.id);
    await first.broker.stop();

    const second = await setup({ logConversation: true, logDir });
    const client = second.connect();
    const history = client.of('history').at(-1);
    expect(history.lines.map((line) => line.id)).toEqual(shown);
    expect(history.lines.map((line) => [line.role, line.text])).toEqual([
      ['user', 'anahtarım *** ve password=***'],
      ['vega', 'anahtarım *** ve password=***'],
    ]);
    expect(history.lines.every((line) => Number.isFinite(line.at))).toBe(true);

    await wakeWith(second, client);
    const instruction = instructionOf(second.fake.received);
    expect(instruction).toContain('Kullanıcı anahtarını söyledi: ***');
    expect(instruction).toContain('Kullanıcı: anahtarım *** ve password=***');
    expect(JSON.stringify(second.fake.received)).not.toContain(GOOGLE_KEY);
    expect(JSON.stringify(second.fake.received)).not.toContain('hunter2secret');
  });

  it('starts the first conversation without an earlier-conversation section', async () => {
    const env = await setup({ logConversation: true });
    const client = env.connect();
    expect(client.of('history').at(-1)).toEqual({ type: 'history', lines: [] });
    await wakeWith(env, client);
    expect(instructionOf(env.fake.received)).not.toContain('Bu sohbette daha önce konuşulanlar');
  });

  it('clears the log, the clients and the resume handle, and the next conversation starts without them', async () => {
    const env = await setup({ logConversation: true });
    const logDir = path.join(env.dir, 'conversations');
    const client = await wakeWith(env);
    const other = env.connect();
    client.speak();
    await waitFor(() => client.of('transcript').some((message) => message.final));
    expect(logFiles(logDir)).toHaveLength(1);

    await env.broker.clearHistory();

    expect(client.lastState().state).toBe('asleep');
    expect(logFiles(logDir)).toEqual([]);
    expect(other.of('history').at(-1)).toEqual({ type: 'history', lines: [] });
    expect(env.manager.rememberConversation).not.toHaveBeenCalled();
    await waitFor(() => env.fake.connections === 0);

    await wakeWith(env, client);
    const setups = env.fake.received.filter((message) => message.setup);
    expect(setups).toHaveLength(2);
    expect(setups[1].setup.sessionResumption?.handle).toBeUndefined();
    expect(setups[1].setup.systemInstruction.parts[0].text).not.toContain('Bu sohbette daha önce konuşulanlar');
    expect(env.connect().of('history').at(-1).lines).toEqual([]);
  });

  it('drops a summary that arrives after the history was cleared', async () => {
    let finishSummary;
    const manager = fakeManager();
    manager.rememberConversation.mockReturnValue(new Promise((resolve) => (finishSummary = resolve)));
    const env = await setup({ logConversation: true, manager });
    await talkAndSleep(env);

    await env.broker.clearHistory();
    finishSummary({ summary: 'Silinmiş konuşma.' });
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(env.conversationLog.readHistory()).toEqual({ lines: [], summary: null, work: [], phone: [] });
  });
});

class FakeLocalVoice extends EventEmitter {
  spoken = [];

  async connect() {}

  sendAudio() {}

  sendText() {}

  close() {}

  speak(text) {
    this.spoken.push(text);
    setImmediate(() => {
      this.emit('audio', Buffer.alloc(320));
      this.emit('outputTranscript', { text });
      this.emit('turnComplete');
    });
  }
}

const manualClock = (start = 1_000_000) => {
  let time = start;
  const pending = new Set();
  return {
    now: () => time,
    setTimeout: (fn, ms) => {
      const timer = { at: time + ms, fn };
      pending.add(timer);
      return timer;
    },
    clearTimeout: (timer) => pending.delete(timer),
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...pending].filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        pending.delete(next);
        time = next.at;
        next.fn();
      }
      time = end;
    },
  };
};

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

const startBrokerWithBrain = async ({ send, createFallback, sessions, logConversation, ...options } = {}) => {
  const clock = manualClock();
  const voice = new FakeLocalVoice();
  const brain = {
    sent: [],
    histories: [],
    closed: 0,
    sessionId: 'ses_b1',
    hostId: 'local',
    send:
      send ??
      (async (text, { history }) => {
        brain.sent.push(text);
        brain.histories.push(history);
      }),
    close: () => {
      brain.closed += 1;
    },
    isBrain: (hostId, sessionId) => hostId === 'local' && sessionId === 'ses_b1',
  };
  const speechOut = { warmed: [], warm: async (lines) => speechOut.warmed.push(...lines) };
  const hosts = fakeHosts();
  hosts.messagesReply = { messages: [{ text: 'Tamam.' }] };
  const execute = hosts.execute.getMockImplementation();
  hosts.execute.mockImplementation(async (hostId, action, args) => (action === 'session.messages' ? hosts.messagesReply : execute(hostId, action, args)));
  if (sessions) hosts.getJson = vi.fn(async (hostId) => ({ sessions: hostId === 'local' ? sessions : [] }));
  const env = await setup({
    ...options,
    hosts,
    brain,
    speechOut,
    apiKey: null,
    createFallback: createFallback ?? (() => voice),
    logConversation,
    now: clock.now,
    timers: clock,
    thresholds: { progressMs: 3500, longMs: 15000 },
  });
  const ws = env.connect();
  ws.say({ type: 'wake' });
  await waitFor(() => ws.lastState()?.state === 'listening');
  return {
    ...env,
    voice,
    brain,
    speechOut,
    clock,
    ws,
    hub: { emit: (hostId, event) => hosts.emitRaw(hostId, event) },
    auditLog: () =>
      fs
        .readFileSync(path.join(env.dir, 'auto-approvals.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  };
};

describe('brain forwarding', () => {
  const hear = async (voice, text) => {
    voice.emit('inputTranscript', { text });
    voice.emit('heard', { text });
    voice.emit('turnComplete');
    await flush();
  };
  const succeed = async ({ hub, brain, clock }) => {
    hub.emit('local', { type: 'session.execution.succeeded', data: { sessionID: brain.sessionId } });
    await flush();
    clock.advance(2000);
    await flush();
  };

  it('sends the heard sentence to the brain and says one cached acknowledgement', async () => {
    const { voice, brain, speechOut } = await startBrokerWithBrain();
    await hear(voice, 'pixel loglarına bak');
    expect(brain.sent).toEqual(['pixel loglarına bak']);
    expect(voice.spoken).toHaveLength(1);
    expect(ACK_LINES).toContain(voice.spoken[0]);
    expect(speechOut.warmed).toEqual(ACK_LINES);
  });

  describe('with the real local voice', () => {
    const tone = (ms) => {
      const pcm = Buffer.alloc(ms * 32);
      for (let offset = 0; offset < pcm.length; offset += 2) pcm.writeInt16LE(10000, offset);
      return pcm;
    };
    const startListening = async () => {
      const recognitions = [];
      const primary = { transcribe: () => new Promise((resolve) => recognitions.push(resolve)) };
      const env = await startBrokerWithBrain({
        createFallback: () =>
          createFallbackVoiceSession({
            openTranscriber: async () => {
              const transcriber = createVegaTranscriber({ primary, fallback: null });
              transcriber.partial = undefined;
              return transcriber;
            },
            synthesize: async () => Buffer.alloc(0),
            logger: { info() {}, warn() {} },
          }),
      });
      const userLines = () => env.ws.of('transcript').filter((message) => message.role === 'user' && message.final && message.text);
      const sayAloud = (ms) => {
        env.ws.audioFrame(tone(ms));
        for (let i = 0; i < 7; i += 1) env.ws.audioFrame(Buffer.alloc(3200));
      };
      return { ...env, recognitions, userLines, sayAloud };
    };

    it('answers neither the sentence a mute cut off nor one still being recognised, and hears again once unmuted', async () => {
      const env = await startListening();
      env.sayAloud(400);
      await waitFor(() => env.recognitions.length === 1);
      env.ws.audioFrame(tone(400));
      env.ws.say({ type: 'mic', on: false });
      env.sayAloud(400);
      env.recognitions[0]('her şeyi sil');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(env.recognitions).toHaveLength(1);
      expect(env.userLines()).toEqual([]);
      expect(env.brain.sent).toEqual([]);

      env.ws.say({ type: 'mic', on: true });
      env.sayAloud(400);
      await waitFor(() => env.recognitions.length === 2);
      env.recognitions[1]('evet');
      await waitFor(() => env.brain.sent.length === 1);
      expect(env.brain.sent).toEqual(['evet']);
      expect(env.userLines().map((message) => message.text)).toEqual(['evet']);
    });

    it('takes a noise for no line and no answer', async () => {
      const env = await startListening();
      env.sayAloud(400);
      await waitFor(() => env.recognitions.length === 1);
      env.recognitions[0]('(Gerilim müziği)');
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(env.userLines()).toEqual([]);
      expect(env.brain.sent).toEqual([]);
    });

    it('still sends a typed message while muted', async () => {
      const env = await startListening();
      env.ws.say({ type: 'mic', on: false });
      env.ws.say({ type: 'text', text: 'durum ne' });
      await waitFor(() => env.brain.sent.length === 1);
      expect(env.brain.sent).toEqual(['durum ne']);
    });
  });

  it('leaves a permission unanswered on a noise, and takes the yes said after it', async () => {
    const env = await startBrokerWithBrain();
    const finishLine = async () => {
      await flush();
      env.clock.advance(2000);
      await flush();
      env.voice.emit('outputTranscript', { text: env.voice.spoken.at(-1) });
      env.voice.emit('turnComplete');
      await flush();
    };
    env.hub.emit('local', { type: 'session.created', data: { sessionID: 'ses_child', info: { parentID: 'ses_b1', title: 'Pixel logları' } } });
    env.hub.emit('local', { type: 'permission.asked', data: { sessionID: 'ses_child', id: 'p-1', action: 'bash', metadata: { input: { command: 'ls' } }, message: 'bash: ls' } });
    await finishLine();
    env.voice.emit('speechEnded', { speechMs: 400 });
    env.voice.emit('heard', { text: spokenWords('[Müzik çalıyor]') });
    env.voice.emit('turnComplete');
    await flush();
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    await hear(env.voice, 'evet');
    await finishLine();
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_child', 'p-1', 'once');
  });

  it('says the acknowledgement once speech ends, before the words are heard, and not again after', async () => {
    const { voice, brain } = await startBrokerWithBrain();
    voice.emit('speechEnded', { speechMs: 800 });
    await flush();
    expect(voice.spoken).toHaveLength(1);
    expect(ACK_LINES).toContain(voice.spoken[0]);
    await hear(voice, 'pixel loglarına bak');
    expect(brain.sent).toEqual(['pixel loglarına bak']);
    expect(voice.spoken).toHaveLength(1);
  });

  it('sends a sentence spoken over a line to the brain once the line is cut short', async () => {
    const { voice, brain } = await startBrokerWithBrain();
    voice.speak = (text) => {
      voice.spoken.push(text);
      voice.emit('audio', Buffer.alloc(320));
      voice.emit('outputTranscript', { text });
    };
    voice.emit('speechEnded', { speechMs: 800 });
    await flush();
    expect(voice.spoken).toHaveLength(1);
    voice.emit('interrupted');
    delete voice.speak;
    voice.emit('speechEnded', { speechMs: 400 });
    await hear(voice, 'dur');
    expect(brain.sent).toEqual(['dur']);
  });

  it('has the local voice prepare a reply that waits behind the line being spoken', async () => {
    const env = await startBrokerWithBrain();
    env.voice.prepared = [];
    env.voice.prepare = (text) => env.voice.prepared.push(text);
    env.voice.speak = (text) => env.voice.spoken.push(text);
    await hear(env.voice, 'testleri koş');
    env.hosts.messagesReply = { messages: [{ text: 'Hepsi geçti.' }] };
    await succeed(env);
    expect(env.voice.spoken).toHaveLength(1);
    expect(env.voice.prepared.at(-1)).toBe('Hepsi geçti.');
  });

  it('waits for the words before acknowledging speech shorter than 600 ms', async () => {
    const { voice, brain } = await startBrokerWithBrain();
    voice.emit('speechEnded', { speechMs: 400 });
    await flush();
    expect(voice.spoken).toEqual([]);
    await hear(voice, 'evet');
    expect(brain.sent).toEqual(['evet']);
    expect(voice.spoken).toHaveLength(1);
  });

  it('runs on the local voice without a Gemini key and without the fallback announcement', async () => {
    const { ws, voice } = await startBrokerWithBrain();
    expect(ws.lastState()).toMatchObject({ voiceAvailable: true, voiceEngine: 'fallback' });
    expect(voice.spoken).not.toContain(FALLBACK_SWITCH_LINE);
  });

  it('speaks only the spoken part of the reply and shows the screen block', async () => {
    const env = await startBrokerWithBrain();
    await hear(env.voice, 'testleri koş');
    env.hosts.messagesReply = { messages: [{ text: 'Hepsi geçti, detayı ekrana koydum.\n<ekran>\n42 test\n</ekran>' }] };
    await succeed(env);
    expect(env.voice.spoken.at(-1)).toBe('Hepsi geçti, detayı ekrana koydum.');
    await waitFor(() => env.ws.of('transcript').some((m) => m.final && m.role === 'vega' && m.screen === '42 test'));
  });

  const TABLE = '<table><tr><td>pi5</td><td>40</td></tr></table>';
  const render = (env, id, input, outcome = 'success', extra = {}) => {
    const send = (type, data) => env.hub.emit('local', { type, data: { sessionID: env.brain.sessionId, id, ...data } });
    send('session.tool.input.started', { name: 'openchamber_render' });
    send('session.tool.called', { input });
    if (outcome) send(`session.tool.${outcome}`, extra);
  };
  const pagesOf = (ws) => ws.of('transcript').filter((line) => line.page);

  it('puts the page the brain draws between the lines, unread, and keeps it for the next client', async () => {
    const env = await startBrokerWithBrain({ logConversation: true });
    await hear(env.voice, 'diskleri tablo yap');
    render(env, 't1', { action: 'render.page', parameters: { widget_code: TABLE, title: 'Diskler' } });
    env.hosts.messagesReply = { messages: [{ text: 'Tablo ekranda.' }] };
    await succeed(env);
    expect(pagesOf(env.ws)).toMatchObject([{ role: 'vega', text: 'Diskler', final: true, page: { html: TABLE } }]);
    expect(env.voice.spoken.at(-1)).toBe('Tablo ekranda.');
    expect(env.voice.spoken.join(' ')).not.toMatch(/Diskler|<|table/);

    const second = env.connect();
    await waitFor(() => second.of('history').length > 0);
    expect(second.of('history')[0].lines.find((line) => line.page)).toMatchObject({ role: 'vega', text: 'Diskler', final: true, page: { html: TABLE } });

    await env.broker.clearHistory();
    expect(fs.readdirSync(path.join(env.dir, 'conversations', 'pages'))).toEqual([]);
  });

  it('shows nothing until the tool accepted the page and one sentence when none came', async () => {
    const env = await startBrokerWithBrain();
    await hear(env.voice, 'grafik çiz');
    render(env, 't1', { widget_code: TABLE }, null);
    await flush();
    expect(pagesOf(env.ws)).toEqual([]);
    render(env, 't2', { widget_code: '' }, 'failed');
    await succeed(env);
    expect(pagesOf(env.ws)).toEqual([]);
    expect(env.ws.of('transcript').filter((line) => /^Sayfa/.test(line.text)).map((line) => line.text)).toEqual(['Sayfa boş geldi, gösterecek bir şey yok.']);
    await hear(env.voice, 'devam et');
    expect(env.brain.sent.at(-1)).toBe('devam et');
  });

  it('stays quiet about a refused page the brain drew again', async () => {
    const env = await startBrokerWithBrain();
    await hear(env.voice, 'grafik çiz');
    render(env, 't1', { widget_code: TABLE }, 'success', { metadata: { openchamber: { ok: false } } });
    render(env, 't2', { widget_code: TABLE });
    await succeed(env);
    expect(pagesOf(env.ws)).toHaveLength(1);
    expect(env.ws.of('transcript').some((line) => /çizilemedi/.test(line.text))).toBe(false);
  });

  it('turns HTML the brain wrote into its reply into a page instead of text or speech', async () => {
    const env = await startBrokerWithBrain();
    await hear(env.voice, 'tablo yap');
    env.hosts.messagesReply = { messages: [{ text: `Tablo hazır.\n<ekran>${TABLE}</ekran>` }] };
    await succeed(env);
    expect(pagesOf(env.ws)).toMatchObject([{ page: { html: TABLE } }]);
    expect(env.voice.spoken.at(-1)).toBe('Tablo hazır.');
    expect(env.ws.of('transcript').some((line) => /<|table/.test(`${line.text}${line.screen ?? ''}`))).toBe(false);
  });

  it('does not hang on a page that waits: it shows at once and the next sentence answers it', async () => {
    const env = await startBrokerWithBrain();
    await hear(env.voice, 'hangisi');
    render(env, 't1', { widget_code: TABLE, awaitAnswer: true }, null);
    await flush();
    expect(pagesOf(env.ws)).toHaveLength(1);
    await hear(env.voice, 'ikincisi');
    expect(env.brain.sent.at(-1)).toBe('ikincisi');
  });

  const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const mediaOf = (ws) => ws.of('transcript').filter((line) => line.media);
  /** A broker whose brain already put files in the folder Vega keeps for them. */
  const withOutput = async (files, options = {}) => {
    const env = await startBrokerWithBrain({ logConversation: true, keepMedia: true, ...options });
    const out = path.join(env.dir, 'media', 'out');
    await waitFor(() => fs.existsSync(out));
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(out, name), body);
    return { ...env, out };
  };
  const drawingClient = (env) => {
    const client = new FakeClient();
    env.broker.attachClient(client);
    client.say({ type: 'hello', clientId: 'draws', platform: 'ios', capabilities: ['media'] });
    return client;
  };

  it('puts the files of a reply on one line, unread, and keeps them for the next client', async () => {
    const env = await withOutput({ 'a.png': PIXEL, 'b.png': PIXEL });
    await hear(env.voice, 'resimleri göster');
    env.hosts.messagesReply = { messages: [{ text: `İkisi de ekranda.\n<dosya ad="Açılış">${env.out}/a.png\n${env.out}/b.png</dosya>` }] };
    await succeed(env);
    await waitFor(() => mediaOf(env.ws).length === 1);
    const [line] = mediaOf(env.ws);
    expect(line).toMatchObject({ role: 'vega', text: 'Açılış', final: true, media: [{ kind: 'image', name: 'a.png', width: 1, height: 1 }, { kind: 'image', name: 'b.png' }] });
    expect(JSON.stringify(env.ws.messages.filter((message) => message.type !== 'media'))).not.toContain(env.out);
    expect(env.voice.spoken.at(-1)).toBe('İkisi de ekranda.');

    const second = env.connect();
    await waitFor(() => second.of('history').length > 0);
    expect(second.of('history')[0].lines.find((entry) => entry.media).media).toEqual(line.media);
  });

  it('opens a file over the screen only for an app that does not draw files', async () => {
    const env = await withOutput({ 'a.png': PIXEL });
    const drawing = drawingClient(env);
    await waitFor(() => drawing.lastState());
    expect(drawing.lastState()).toMatchObject({ files: true });
    await hear(env.voice, 'göster');
    env.hosts.messagesReply = { messages: [{ text: `Ekranda. ![](${env.out}/a.png)` }] };
    await succeed(env);
    await waitFor(() => mediaOf(drawing).length === 1 && env.ws.of('media').length === 1);
    expect(drawing.of('media')).toEqual([]);
  });

  it('still writes down what the brain finishes after the call ended, without waking or speaking', async () => {
    const env = await withOutput({ 'a.png': PIXEL });
    await hear(env.voice, 'sayfa çiz, resmi göster');
    const send = (type, data = {}) => env.hub.emit('local', { type, data: { sessionID: 'ses_b1', id: 'r1', ...data } });
    env.brain.close = () => {
      env.brain.isBrain = () => false;
    };
    env.ws.say({ type: 'sleep' });
    await waitFor(() => env.ws.lastState().state === 'asleep');
    const before = env.voice.spoken.length;
    send('session.tool.input.started', { name: 'mcp__openchamber__openchamber_render' });
    send('session.tool.called', { input: { action: 'render.page', parameters: { title: 'Boş disk', widget_code: '<p>12 GB</p>' } } });
    send('session.tool.success');
    env.hosts.messagesReply = { messages: [{ text: `Sayfa hazır.<dosya>${env.out}/a.png</dosya>` }] };
    send('session.execution.succeeded');
    await waitFor(() => env.ws.of('transcript').some((line) => line.text === 'Sayfa hazır.'));
    expect(pagesOf(env.ws)).toHaveLength(1);
    expect(mediaOf(env.ws)).toHaveLength(1);
    expect(env.ws.lastState().state).toBe('asleep');
    expect(env.voice.spoken).toHaveLength(before);

    // The session is the user's from here on; what they ask it elsewhere stays out of the conversation.
    send('session.execution.started');
    send('session.execution.succeeded');
    await flush();
    expect(env.ws.of('transcript').filter((line) => line.text === 'Sayfa hazır.')).toHaveLength(1);
  });

  it('says in one sentence which file could not be shown and shows the rest', async () => {
    const env = await withOutput({ 'a.png': PIXEL });
    await hear(env.voice, 'göster');
    env.hosts.messagesReply = { messages: [{ text: `Ekranda.<dosya>${env.out}/a.png\n/etc/passwd</dosya><dosya makine="yok">/x.png</dosya>` }] };
    await succeed(env);
    await waitFor(() => env.ws.of('transcript').some((line) => /x\.png gösterilemedi/.test(line.text)));
    expect(mediaOf(env.ws)).toHaveLength(1);
    expect(env.ws.of('transcript').some((line) => /^passwd gösterilemedi/.test(line.text))).toBe(true);
  });

  it('shows a file the brain opened with file.open once, though the reply names it too', async () => {
    const env = await withOutput({ 'a.png': PIXEL });
    await hear(env.voice, 'aç');
    const send = (type, data) => env.hub.emit('local', { type, data: { sessionID: env.brain.sessionId, id: 'o1', ...data } });
    send('session.tool.input.started', { name: 'mcp__openchamber__openchamber' });
    send('session.tool.called', { input: { action: 'file.open', parameters: { path: `${env.out}/a.png` } } });
    send('session.tool.success', {});
    await waitFor(() => mediaOf(env.ws).length === 1);
    env.hosts.messagesReply = { messages: [{ text: `Açtım.<dosya>${env.out}/a.png</dosya>` }] };
    await succeed(env);
    await flush();
    expect(mediaOf(env.ws)).toHaveLength(1);
  });

  it('draws an HTML file as a page and hands its local pictures out by id', async () => {
    const env = await withOutput({ 'a.png': PIXEL });
    fs.writeFileSync(path.join(env.out, 'rapor.html'), `<h1>Rapor</h1><img src="${env.out}/a.png">`);
    await hear(env.voice, 'raporu göster');
    env.hosts.messagesReply = { messages: [{ text: `Rapor ekranda.<dosya>${env.out}/rapor.html</dosya>` }] };
    await succeed(env);
    await waitFor(() => pagesOf(env.ws).length === 1);
    const [{ page, text }] = pagesOf(env.ws);
    expect(text).toBe('Rapor');
    expect(page.images).toMatchObject([{ kind: 'image', name: 'a.png' }]);
    expect(page.html).toContain(`src="vega-media:${page.images[0].id}"`);
    expect(page.html).not.toContain(env.out);

    const second = env.connect();
    await waitFor(() => second.of('history').length > 0);
    expect(second.of('history')[0].lines.find((line) => line.page).page).toEqual(page);
  });

  it('gives the brain the path of a sent file and keeps only its id in the line', async () => {
    const env = await withOutput({});
    const media = env.broker.media;
    const { id } = await media.begin({ name: 'fiş.png', size: PIXEL.length });
    await media.append(id, 0, Readable.from([PIXEL]));
    env.ws.say({ type: 'text', text: 'bu ne', files: [id] });
    await waitFor(() => env.brain.sent.length === 1);
    expect(env.brain.sent[0]).toMatch(/^bu ne\n\n\[Kullanıcının gönderdiği dosyalar\./);
    const sent = /^- (.+) \(image\/png, \d+ bayt\)$/m.exec(env.brain.sent[0])[1];
    expect(fs.readFileSync(sent)).toEqual(PIXEL);
    expect(mediaOf(env.ws)).toMatchObject([{ role: 'user', text: 'bu ne', media: [{ id, name: 'fiş.png' }] }]);
    expect(JSON.stringify(env.ws.messages)).not.toContain(env.dir);
  });

  it('puts pictures with their own captions side by side, and another kind of file on its own line', async () => {
    const env = await withOutput({ 'a.png': PIXEL, 'b.png': PIXEL, 'c.csv': 'x,y' });
    await hear(env.voice, 'ikisini göster');
    env.hosts.messagesReply = { messages: [{ text: `<dosya ad="Önce">${env.out}/a.png</dosya><dosya ad="Sonra">${env.out}/b.png</dosya><dosya ad="Tablo">${env.out}/c.csv</dosya>` }] };
    await succeed(env);
    await waitFor(() => mediaOf(env.ws).length === 2);
    expect(mediaOf(env.ws).map(({ text, media }) => [text, media.map(({ name }) => name)])).toEqual([['Önce · Sonra', ['a.png', 'b.png']], ['Tablo', ['c.csv']]]);
  });

  it('takes files from the share menu without taking the call from the app', async () => {
    const env = await withOutput({});
    env.ws.say({ type: 'text', text: 'merhaba' });
    await waitFor(() => env.brain.sent.length === 1);
    const sheet = env.connect();
    const { id } = await env.broker.media.begin({ name: 'a.png', size: PIXEL.length });
    await env.broker.media.append(id, 0, Readable.from([PIXEL]));
    sheet.say({ type: 'text', text: 'buna bak', files: [id], share: true });
    await waitFor(() => mediaOf(env.ws).length === 1);
    expect(env.ws.lastState().reason).not.toBe('başka cihazda');
    expect(sheet.lastState().reason).toBe('başka cihazda');
  });

  it('asks for a file again when it did not arrive, and still passes the words on', async () => {
    const env = await withOutput({});
    env.ws.say({ type: 'text', text: 'bu ne', files: ['yok'] });
    await waitFor(() => env.brain.sent.length === 1);
    expect(env.brain.sent[0]).toBe('bu ne');
    expect(env.ws.of('error').at(-1).message).toMatch(/yeniden gönder/);
  });

  it('forgets shown and sent files with the conversation', async () => {
    const env = await withOutput({ 'a.png': PIXEL });
    const { item } = await env.broker.media.register('local', 'a.png');
    await env.broker.clearHistory();
    await expect(env.broker.media.open(item.id)).rejects.toMatchObject({ status: 410 });
    expect(fs.readdirSync(env.out)).toEqual([]);
  });

  it('cleans leaked markdown, paths and hashes before speaking and audits it', async () => {
    const env = await startBrokerWithBrain();
    await hear(env.voice, 'durum');
    env.hosts.messagesReply = { messages: [{ text: '**Bitti.** Değişiklik `server/lib/vega/brain.js` içinde, commit 97c5cd16.' }] };
    await succeed(env);
    expect(env.voice.spoken.at(-1)).toBe('Bitti. Değişiklik ekranda içinde, commit ekranda.');
    expect(env.auditLog().find((entry) => entry.event === 'speech_sanitized')).toMatchObject({ removed: expect.arrayContaining(['markdown', 'path', 'hash']) });
  });

  it('narrates the brain tool calls without reading the path aloud', async () => {
    const { voice, brain, hub, clock } = await startBrokerWithBrain();
    await hear(voice, 'logları incele');
    hub.emit('local', { type: 'session.tool.input.started', data: { sessionID: brain.sessionId, id: 't1', name: 'bash' } });
    hub.emit('local', { type: 'session.tool.called', data: { sessionID: brain.sessionId, id: 't1', input: { command: 'tail -n 50 /var/log/pixel.log' } } });
    clock.advance(4000);
    await flush();
    expect(voice.spoken.slice(1).some((line) => PHRASES.logs.includes(line))).toBe(true);
    expect(voice.spoken.join('\n')).not.toMatch(/\/var\/log/);
  });

  it('does not forward the end of a line Vega itself spoke', async () => {
    const { voice, brain } = await startBrokerWithBrain();
    await hear(voice, 'merhaba');
    voice.emit('outputTranscript', { text: ACK_LINES[0] });
    voice.emit('turnComplete');
    await flush();
    expect(brain.sent).toEqual(['merhaba']);
  });

  it('forwards typed text to the brain too', async () => {
    const { ws, brain } = await startBrokerWithBrain();
    ws.say({ type: 'text', text: 'pi5 diski ne durumda' });
    await waitFor(() => brain.sent.length === 1);
    expect(brain.sent).toEqual(['pi5 diski ne durumda']);
  });

  it('says why when the brain cannot be reached', async () => {
    const { voice, clock } = await startBrokerWithBrain({ send: async () => Promise.reject(new Error('connection refused')) });
    await hear(voice, 'durum');
    clock.advance(2000);
    await flush();
    expect(voice.spoken.at(-1)).toMatch(/^Beyin oturumuna ulaşamadım: connection refused/);
  });

  it('follows a sub-session the brain started without asking the manager to summarise it', async () => {
    const env = await startBrokerWithBrain();
    env.hub.emit('local', { type: 'session.created', data: { sessionID: 'ses_child', info: { parentID: 'ses_b1', title: 'Pixel logları' } } });
    expect(env.jobs.findBySession('local', 'ses_child')).toMatchObject({ title: 'Pixel logları', status: 'running' });
    env.hub.emit('local', { type: 'session.execution.succeeded', data: { sessionID: 'ses_child' } });
    await flush();
    expect(env.manager.summarize).not.toHaveBeenCalled();
  });

  it.each([
    [800, 'pixel loglarına bak'],
    [400, 'evet'],
  ])('keeps a %i ms sentence on the real local voice when a queued line is said before its words are heard', async (speechMs, sentence) => {
    let hearWords;
    const createFallback = () =>
      createFallbackVoiceSession({
        openTranscriber: async () => {
          const transcriber = new EventEmitter();
          transcriber.appendPcm16 = () => {};
          transcriber.commit = () => {
            hearWords = () => transcriber.emit('transcript', { transcript: sentence });
          };
          transcriber.close = () => {};
          return transcriber;
        },
        synthesize: async () => Buffer.alloc(4800),
        logger: { warn: () => {}, info: () => {} },
      });
    const { ws, brain, broker, clock } = await startBrokerWithBrain({ createFallback });
    ws.emit('message', loudAudio(speechMs), true);
    for (let i = 0; i < 7; i += 1) ws.speak(3200);
    await waitFor(() => typeof hearWords === 'function');
    broker.injectText('Hâlâ loglara bakıyor.');
    await flush();
    hearWords();
    await waitFor(() => brain.sent.length === 1);
    expect(brain.sent).toEqual([sentence]);
    clock.advance(2000);
    await waitFor(() => spoken(ws, 'narrator').includes('Hâlâ loglara bakıyor.'));
  });

  it('sends both of two quick sentences on the real local voice while their words are still being heard', async () => {
    const heardLater = [];
    const sentences = ['pixel loglarına bak', 'sonra testleri koş'];
    const createFallback = () =>
      createFallbackVoiceSession({
        openTranscriber: async () => {
          const transcriber = new EventEmitter();
          transcriber.appendPcm16 = () => {};
          transcriber.commit = () => {
            const transcript = sentences[heardLater.length];
            heardLater.push(() => transcriber.emit('transcript', { transcript }));
          };
          transcriber.close = () => {};
          return transcriber;
        },
        synthesize: async () => Buffer.alloc(4800),
        logger: { warn: () => {}, info: () => {} },
      });
    const { ws, brain } = await startBrokerWithBrain({ createFallback });
    for (let sentence = 0; sentence < 2; sentence += 1) {
      ws.emit('message', loudAudio(800), true);
      for (let i = 0; i < 7; i += 1) ws.speak(3200);
      await waitFor(() => heardLater.length === sentence + 1);
      await flush();
    }
    for (const hearWords of heardLater) hearWords();
    await waitFor(() => brain.sent.length === 2);
    expect(brain.sent).toEqual(sentences);
  });

  it('says it did not hear when an acknowledged sound turns out to have no words', async () => {
    const { voice, brain } = await startBrokerWithBrain();
    voice.emit('speechEnded', { speechMs: 800 });
    await flush();
    voice.emit('heard', { text: '' });
    voice.emit('turnComplete');
    await flush();
    expect(brain.sent).toEqual([]);
    expect(voice.spoken.at(-1)).toBe('Seni duyamadım, tekrar söyler misin?');
  });

  it('stops the narration of the first request once a second sentence is sent', async () => {
    const env = await startBrokerWithBrain();
    await hear(env.voice, 'logları incele');
    await hear(env.voice, 'boş ver, testleri koş');
    env.hosts.messagesReply = { messages: [{ text: 'Hepsi geçti.' }] };
    await succeed(env);
    const afterReply = env.voice.spoken.length;
    env.clock.advance(20000);
    await flush();
    expect(env.voice.spoken.at(afterReply - 1)).toBe('Hepsi geçti.');
    expect(env.voice.spoken.slice(afterReply)).toEqual([]);
  });

  it('stops narrating when the brain run is interrupted', async () => {
    const { voice, brain, hub, clock } = await startBrokerWithBrain();
    await hear(voice, 'logları incele');
    const before = voice.spoken.length;
    hub.emit('local', { type: 'session.execution.interrupted', data: { sessionID: brain.sessionId } });
    await flush();
    clock.advance(20000);
    await flush();
    expect(voice.spoken.slice(before)).toEqual([]);
  });

  it('stays asleep when a brain reply arrives after sleep', async () => {
    const env = await startBrokerWithBrain();
    let releaseMessages;
    const execute = env.hosts.execute.getMockImplementation();
    env.hosts.execute.mockImplementation((hostId, action, args) =>
      action === 'session.messages' ? new Promise((resolve) => (releaseMessages = () => resolve({ messages: [{ text: 'Hepsi geçti.' }] }))) : execute(hostId, action, args),
    );
    await hear(env.voice, 'testleri koş');
    env.hub.emit('local', { type: 'session.execution.succeeded', data: { sessionID: env.brain.sessionId } });
    await waitFor(() => typeof releaseMessages === 'function');
    env.brain.isBrain = () => false;
    env.ws.say({ type: 'sleep' });
    await waitFor(() => env.ws.lastState()?.state !== 'listening');
    const asleep = env.ws.lastState().state;
    releaseMessages();
    await flush();
    env.clock.advance(2000);
    await flush();
    expect(env.ws.lastState().state).toBe(asleep);
    expect(env.voice.spoken).not.toContain('Hepsi geçti.');
  });

  it('answers a permission of a brain sub-session by voice, and sends anything but a clear yes or no to the brain', async () => {
    const env = await startBrokerWithBrain();
    const finishLine = async () => {
      await flush();
      env.clock.advance(2000);
      await flush();
      env.voice.emit('outputTranscript', { text: env.voice.spoken.at(-1) });
      env.voice.emit('turnComplete');
      await flush();
    };
    const ask = async (id, command) => {
      env.hub.emit('local', { type: 'permission.asked', data: { sessionID: 'ses_child', id, action: 'bash', metadata: { input: { command } }, message: `bash: ${command}` } });
      await finishLine();
    };
    env.hub.emit('local', { type: 'session.created', data: { sessionID: 'ses_child', info: { parentID: 'ses_b1', title: 'Pixel logları' } } });

    await ask('p-1', 'ls -la');
    await hear(env.voice, 'Evet.');
    await finishLine();
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_child', 'p-1', 'once');
    expect(env.voice.spoken.at(-1)).toBe('Onayladım.');

    await ask('p-2', 'cat README.md');
    await hear(env.voice, 'hayır');
    await finishLine();
    expect(env.hosts.replyPermission).toHaveBeenLastCalledWith('local', 'ses_child', 'p-2', 'reject');
    expect(env.voice.spoken.at(-1)).toBe('Reddettim.');

    await ask('p-3', 'rm -rf build');
    await hear(env.voice, 'evet');
    await finishLine();
    expect(env.voice.spoken.at(-1)).toBe('İzne cevap veremedim: ekrandan onay gerekiyor.');
    expect(env.hosts.replyPermission).toHaveBeenCalledTimes(2);

    await hear(env.voice, 'evet ama önce testleri koş');
    expect(env.brain.sent).toEqual(['evet ama önce testleri koş']);
  });

  it('sends a yes to the brain once a permission read aloud is no longer the last question', async () => {
    const env = await startBrokerWithBrain();
    const finishLine = async () => {
      await flush();
      env.clock.advance(2000);
      await flush();
      env.voice.emit('outputTranscript', { text: env.voice.spoken.at(-1) });
      env.voice.emit('turnComplete');
      await flush();
    };
    const ask = async (id) => {
      env.hub.emit('local', { type: 'permission.asked', data: { sessionID: 'ses_child', id, action: 'bash', metadata: { input: { command: 'ls' } }, message: 'bash: ls' } });
      await finishLine();
    };
    env.hub.emit('local', { type: 'session.created', data: { sessionID: 'ses_child', info: { parentID: 'ses_b1', title: 'Pixel logları' } } });

    await ask('p-1');
    await hear(env.voice, 'pixel loglarını da göster');
    await hear(env.voice, 'evet');
    expect(env.brain.sent).toEqual(['pixel loglarını da göster', 'evet']);

    await ask('p-2');
    env.hosts.messagesReply = { messages: [{ text: 'Testleri de koşayım mı?' }] };
    env.hub.emit('local', { type: 'session.execution.succeeded', data: { sessionID: 'ses_b1' } });
    await finishLine();
    await hear(env.voice, 'evet');
    expect(env.brain.sent.at(-1)).toBe('evet');
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
  });

  it('sends a yes begun before a permission line was said to the brain, and answers only a yes said after it', async () => {
    const env = await startBrokerWithBrain();
    const finishLine = async () => {
      await flush();
      env.clock.advance(2000);
      await flush();
      env.voice.emit('outputTranscript', { text: env.voice.spoken.at(-1) });
      env.voice.emit('turnComplete');
      await flush();
    };
    env.hub.emit('local', { type: 'session.created', data: { sessionID: 'ses_child', info: { parentID: 'ses_b1', title: 'Pixel logları' } } });

    env.voice.emit('speechEnded', { speechMs: 400 });
    env.hub.emit('local', { type: 'permission.asked', data: { sessionID: 'ses_child', id: 'p-9', action: 'bash', metadata: { input: { command: 'ls' } }, message: 'bash: ls' } });
    await flush();
    await hear(env.voice, 'evet');
    expect(env.brain.sent).toEqual(['evet']);
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();

    await finishLine();
    expect(env.voice.spoken[0]).toMatch(/izin istiyor/);
    env.clock.advance(1000);
    env.voice.emit('speechEnded', { speechMs: 400 });
    await hear(env.voice, 'evet');
    await finishLine();
    await finishLine();
    expect(env.hosts.replyPermission).toHaveBeenCalledWith('local', 'ses_child', 'p-9', 'once');
    expect(env.voice.spoken).toContain('Onayladım.');
  });

  it('closes the brain session on sleep', async () => {
    const { ws, voice, brain } = await startBrokerWithBrain();
    await hear(voice, 'bir');
    ws.say({ type: 'sleep' });
    await waitFor(() => brain.closed === 1);
  });
});

describe('earlier conversation for the brain', () => {
  const type = async ({ ws }, text) => {
    ws.say({ type: 'text', text });
    await flush();
  };
  const sleep = async ({ ws }) => {
    ws.say({ type: 'sleep' });
    await waitFor(() => ws.lastState().state === 'asleep');
  };

  it('gives a new call the talk before it, masked and without its own sentence', async () => {
    const env = await startBrokerWithBrain({ logConversation: true });
    await type(env, 'raporu özetle password=hunter2secret');
    await sleep(env);
    await type(env, 'ona devam et');
    const [first, second] = env.brain.histories;
    expect(first).toBe('');
    expect(second).toContain('raporu özetle password=***');
    expect(second).not.toContain('ona devam et\n');
    expect(second).not.toContain('hunter2secret');
  });

  it('gives nothing after the history was cleared', async () => {
    const env = await startBrokerWithBrain({ logConversation: true });
    await type(env, 'raporu özetle');
    await env.broker.clearHistory();
    await type(env, 'merhaba');
    expect(env.brain.histories).toEqual(['', '']);
  });
});

describe('main session watch', () => {
  // Waking, a 20 s turn and the grouping pause must fit in the 30 s before Vega falls asleep.
  const settle = async ({ clock }, ms = 4000) => {
    await flush();
    clock.advance(ms);
    await flush();
  };
  const finish = async (env, sessionID) => {
    env.hub.emit('local', { type: 'session.execution.started', data: { sessionID } });
    env.clock.advance(20_000);
    env.hub.emit('local', { type: 'session.execution.succeeded', data: { sessionID } });
    await settle(env);
  };

  it('says that a session Vega did not open finished, without a path in its title', async () => {
    const env = await startBrokerWithBrain({ sessions: [{ id: 'm1', title: 'Rapor /srv/gizli/rapor.md', state: 'idle' }] });
    await settle(env);
    await finish(env, 'm1');
    expect(env.voice.spoken).toHaveLength(1);
    expect(env.voice.spoken[0]).toMatch(/^Rapor .*bitti\.$/);
    expect(env.voice.spoken[0]).not.toContain('/srv');
  });

  it('leaves the brain and the jobs of Vega to their own lines', async () => {
    const sessions = [{ id: 'ses_b1', title: 'Vega', state: 'idle' }, { id: 's-job', title: 'İş', state: 'waiting-input' }];
    const env = await startBrokerWithBrain({ sessions });
    env.jobs.add({ hostId: 'local', hostLabel: 'Mac', sessionId: 's-job', title: 'İş' });
    await settle(env);
    await finish(env, 'ses_b1');
    expect(env.voice.spoken).toEqual(['Tamam.']);
  });

  it('stays asleep for a session that finishes and tells it on the next wake', async () => {
    const env = await startBrokerWithBrain({ sessions: [{ id: 'm1', title: 'Rapor', state: 'idle' }] });
    await settle(env);
    env.ws.say({ type: 'sleep' });
    await waitFor(() => env.ws.lastState().state === 'asleep');
    await finish(env, 'm1');
    expect(env.ws.lastState().state).toBe('asleep');
    expect(env.voice.spoken).toEqual([]);
    env.ws.say({ type: 'wake' });
    await waitFor(() => env.ws.lastState().state === 'listening');
    await settle(env);
    expect(env.voice.spoken).toEqual(['Sen yokken Rapor bitti.']);
  });

  it('sends a yes said after a watch line to the brain, not to the permission read before it', async () => {
    const env = await startBrokerWithBrain({ sessions: [{ id: 'm1', title: 'Rapor', state: 'idle' }] });
    await settle(env);
    const finishLine = async () => {
      env.voice.emit('outputTranscript', { text: env.voice.spoken.at(-1) });
      env.voice.emit('turnComplete');
      await flush();
    };
    env.hub.emit('local', { type: 'session.created', data: { sessionID: 'ses_child', info: { parentID: 'ses_b1', title: 'Pixel' } } });
    env.hub.emit('local', { type: 'permission.asked', data: { sessionID: 'ses_child', id: 'p-1', action: 'bash', metadata: { input: { command: 'ls' } }, message: 'bash: ls' } });
    await settle(env, 2000);
    expect(env.voice.spoken.at(-1)).toMatch(/Onaylıyor musun\?$/);
    await finishLine();
    env.hub.emit('local', { type: 'session.execution.failed', data: { sessionID: 'm1' } });
    await settle(env);
    expect(env.voice.spoken.at(-1)).toBe('Rapor hata verdi.');
    await finishLine();
    env.voice.emit('inputTranscript', { text: 'evet' });
    env.voice.emit('heard', { text: 'evet' });
    env.voice.emit('turnComplete');
    await flush();
    expect(env.hosts.replyPermission).not.toHaveBeenCalled();
    expect(env.brain.sent).toEqual(['evet']);
  });

  it('does not put off sleep with a watch line', async () => {
    const env = await startBrokerWithBrain({ sessions: [{ id: 'm1', title: 'Rapor', state: 'idle' }] });
    await settle(env);
    await finish(env, 'm1');
    expect(env.voice.spoken).toEqual(['Rapor bitti.']);
    expect(env.ws.lastState().state).toBe('listening');
    await settle(env, 2000);
    expect(env.ws.lastState().state).toBe('asleep');
  });
});

describe('phone notices', () => {
  const PHONE = ['utterance', 'work', 'notices'];
  /** Hosts whose session list and open requests a test sets; every other read stays the shared fake's. */
  const phoneHosts = ({ rows = [], permissions = [] } = {}) => {
    const hosts = fakeHosts();
    const readOther = hosts.getJson.getMockImplementation();
    hosts.getJson.mockImplementation(async (hostId, route) => {
      if (route === '/api/sessions/summary') return { sessions: hostId === 'pi5' ? rows : [] };
      if (route.startsWith('/api/permission/request')) return { data: permissions };
      if (/^\/api\/session\//.test(route)) return { data: [] };
      return readOther(hostId, route);
    });
    return hosts;
  };
  const joinPhone = (env, capabilities = PHONE) => {
    const client = new FakeClient();
    env.broker.attachClient(client);
    client.say({ type: 'hello', clientId: `phone-${capabilities.length}`, platform: 'ios', capabilities });
    return client;
  };

  it('gives its settings only to a client that knows them, and only when it can send', async () => {
    const env = await setup({ sendPhonePush: vi.fn() });
    const phone = joinPhone(env);
    const older = joinPhone(env, ['utterance']);
    expect(phone.lastState().phoneNotices).toBe(true);
    expect(phone.of('notices')).toEqual([{ type: 'notices', settings: expect.objectContaining({ asks: true, scheduledStarted: false }), muted: [] }]);
    expect(older.of('notices')).toEqual([]);

    const without = await setup();
    const lone = joinPhone(without);
    expect(lone.lastState().phoneNotices).toBe(false);
    expect(lone.of('notices')).toEqual([]);
    lone.say({ type: 'notices.set', settings: { asks: false } });
    expect(lone.of('error')).toEqual([]);
  });

  it('shows a changed setting and a muted session on every phone', async () => {
    const env = await setup({ sendPhonePush: vi.fn() });
    const [first, second] = [joinPhone(env), joinPhone(env)];
    first.say({ type: 'notices.set', settings: { finished: false } });
    first.say({ type: 'notices.mute', hostId: 'pi5', sessionId: 's-1', muted: true });
    expect(second.of('notices').at(-1)).toMatchObject({ settings: { finished: false }, muted: [{ hostId: 'pi5', sessionId: 's-1' }] });
  });

  it("tells a finished job once, in Vega's own words", async () => {
    const sendPhonePush = vi.fn(async () => {});
    const hosts = phoneHosts({ rows: [{ id: 's-1', title: 'Gate logları', state: 'idle' }] });
    const env = await setup({ sendPhonePush, hosts });
    await startJob(env);
    hosts.emit('pi5', 'session.execution.started', {});
    hosts.emit('pi5', 'session.execution.succeeded', {});
    await waitFor(() => sendPhonePush.mock.calls.length === 1);
    expect(sendPhonePush.mock.calls[0][0].sealed).toEqual({ title: 'Gate logları · Pi5', body: 'Loglarda hata yok.', data: { kind: 'finished', hostId: 'pi5', sessionId: 's-1' } });
    await new Promise((resolve) => setTimeout(resolve, 4500));
    expect(sendPhonePush).toHaveBeenCalledTimes(1);
  }, 12_000);

  it('hands a job that could not start back to the phone with its text', async () => {
    const sendPhonePush = vi.fn(async () => {});
    const hosts = phoneHosts();
    hosts.createRestrictedSession.mockRejectedValue(new Error('Pi5 is unreachable'));
    const env = await setup({ sendPhonePush, hosts });
    await env.broker.handleToolCall({ name: 'delegate', args: { request: 'Pi5te gate loglarına bak' } });
    await waitFor(() => sendPhonePush.mock.calls.length === 1);
    expect(sendPhonePush.mock.calls[0][0].sealed).toMatchObject({ title: 'İletilemedi: Gate logları · Pi5', data: { kind: 'undelivered', draft: 'logları oku' } });
  });

  it('tells a waiting permission, but not while its session is on the phone', async () => {
    const sendPhonePush = vi.fn(async () => {});
    const permission = { id: 'p-1', sessionID: 's-1', action: 'bash', metadata: { input: { command: 'git push' } }, message: 'bash: git push' };
    const hosts = phoneHosts({ rows: [{ id: 's-1', title: 'Gate logları', state: 'waiting' }], permissions: [permission] });
    const env = await setup({ sendPhonePush, hosts });
    const phone = joinPhone(env);
    const wait = () => new Promise((resolve) => setTimeout(resolve, 3400));

    phone.say({ type: 'notices.screen', active: true, hostId: 'pi5', sessionId: 's-1' });
    hosts.emit('pi5', 'permission.asked', permission);
    await wait();
    expect(sendPhonePush).not.toHaveBeenCalled();

    phone.emit('close');
    hosts.emit('pi5', 'permission.asked', permission);
    await wait();
    expect(sendPhonePush).toHaveBeenCalledTimes(1);
    expect(sendPhonePush.mock.calls[0][0]).toMatchObject({ level: 'time-sensitive', sealed: { data: { kind: 'permission', hostId: 'pi5', sessionId: 's-1', itemId: 'p-1' } } });
  }, 12_000);
});

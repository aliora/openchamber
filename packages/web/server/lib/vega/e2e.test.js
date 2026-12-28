import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';

import { createBrain } from './brain.js';
import { createBroker } from './broker.js';
import { startFakeGeminiServer } from './fake-gemini-server.js';
import { createFallbackVoiceSession } from './fallback-voice.js';
import { createGeminiLiveSession } from './gemini-live.js';
import { createGeminiTtsStream } from './gemini-tts.js';
import { createHostRegistry } from './hosts.js';
import { createJobStore } from './jobs.js';
import { createManager } from './manager.js';
import { ashboundForm } from './fake-openchamber-hosts.js';
import { createNarrator } from './narrator.js';
import { createSpeechOut } from './speech-out.js';
import { ACK_LINES } from './spoken-reply.js';
import { createVoiceStages } from './voice-stages.js';

const GATE_DIR = '/srv/gate';
// A real result that says "sorun yok": the honesty log must not count it.
const SUMMARY = 'Lane 2 röle hatası yeniden denemede düzelmiş, şu an sorun yok.';
const CLAUDE_CONTROLS = { engine: 'claude', permissionModes: [{ id: 'manual', tier: 'ask' }, { id: 'auto', tier: 'auto' }] };

const readBody = (req) =>
  new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body ? JSON.parse(body) : undefined));
  });

const waitFor = async (predicate, timeoutMs = 5000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const decisionText = (decision) => `\`\`\`json\n${JSON.stringify(decision)}\n\`\`\``;

/**
 * An OpenChamber host over real HTTP: the control actions Vega uses, session read and permission-mode
 * PATCH, form and permission replies, and the global event stream. Events have the shapes the claude-code
 * engine sends: a form's session id only inside the form, capitalized tool names, `action: 'Bash'`.
 */
const startFakeHost = async ({ hostId, projects, decide = async () => decisionText({ say: '', actions: [] }), others = [], forms = [] }) => {
  const sessions = new Map(others.map((session) => [session.id, { engine: 'claude', status: 'idle', lastText: '', ...session }]));
  const streams = new Set();
  const replies = [];
  const sends = [];
  let eventCounter = 0;

  const emit = (type, data) => {
    eventCounter += 1;
    const payload = JSON.stringify({ id: `evt-${eventCounter}`, type, created: Date.now(), data });
    for (const res of streams) res.write(`data: ${payload}\n\n`);
  };

  const sessionOr404 = (sessionId) => {
    const session = sessions.get(sessionId);
    if (!session) throw Object.assign(new Error(`Session not found: ${sessionId}`), { status: 404 });
    return session;
  };

  const control = async ({ action, input }) => {
    if (action === 'projects.list') return { projects };
    const session = sessionOr404(input.sessionId);
    if (action === 'session.send') {
      sends.push({ sessionId: session.id, prompt: input.prompt, wait: Boolean(input.wait) });
      if (input.wait) return { lastAssistantMessage: { text: await decide(input.prompt) } };
      session.status = 'busy';
      emit('session.execution.started', { sessionID: session.id });
      return { action: 'send', sessionId: session.id, promptDispatched: true };
    }
    if (action === 'session.status') return { sessionStatus: { type: session.status } };
    if (action === 'session.messages') return { messages: session.lastText ? [{ role: 'assistant', text: session.lastText }] : [] };
    throw Object.assign(new Error(`unexpected action ${action}`), { status: 400 });
  };

  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    const json = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    try {
      if (req.url === '/api/global/event') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': connected\n\n');
        streams.add(res);
        req.on('close', () => streams.delete(res));
        return;
      }
      if (req.url === '/api/openchamber/control') return json(200, await control(body));
      if (req.url === '/api/session' && req.method === 'POST') {
        const sessionId = `${hostId}-s${sessions.size + 1}`;
        const directory = body.location.directory;
        sessions.set(sessionId, { id: sessionId, engine: 'claude', permissionMode: 'auto', model: body.model, parentID: body.parentID, status: 'idle', lastText: '' });
        emit('session.created', { sessionID: sessionId, location: { directory } });
        return json(200, { data: { ...sessions.get(sessionId), directory } });
      }
      const url = new URL(req.url, 'http://host');
      if (url.pathname === '/api/sessions/summary') {
        return json(200, { projects: [], sessions: others.map((session) => ({ id: session.id, title: session.title, directory: session.directory, state: session.state, updatedAt: Date.now() })) });
      }
      const inDirectory = (sessionId) => others.some((session) => session.id === sessionId && session.directory === url.searchParams.get('directory'));
      if (url.pathname === '/api/form') return json(200, { data: forms.filter((form) => inDirectory(form.sessionID)) });
      if (url.pathname === '/api/permission/request') return json(200, { data: [] });
      if (req.url === '/api/engines/controls') return json(200, { data: [CLAUDE_CONTROLS] });
      const reply = req.url.match(/^\/api\/session\/([^/]+)\/(form|permission)\/([^/]+)\/reply$/);
      if (reply) {
        const [, sessionId, kind, itemId] = reply.map(decodeURIComponent);
        replies.push({ sessionId, kind, itemId, body });
        const answered = forms.findIndex((form) => form.id === itemId);
        if (answered !== -1) {
          forms.splice(answered, 1);
          others.find((session) => session.id === sessionId).state = 'running';
        }
        emit(`${kind}.replied`, kind === 'form' ? { sessionID: sessionId, id: itemId } : { sessionID: sessionId, requestID: itemId });
        return json(200, { ok: true });
      }
      const sessionRoute = req.url.match(/^\/api\/session\/([^/]+)$/);
      if (sessionRoute) {
        const session = sessionOr404(decodeURIComponent(sessionRoute[1]));
        if (req.method === 'PATCH') Object.assign(session, body);
        return json(200, { data: session });
      }
      json(404, { error: 'not found' });
    } catch (error) {
      json(error.status ?? 500, { error: error.message });
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  let toolCounter = 0;
  const jobSends = () => sends.filter((send) => !send.wait);
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    sessions,
    replies,
    sends,
    jobSends,
    streamCount: () => streams.size,
    tool(sessionId, name, input) {
      toolCounter += 1;
      const id = `toolu_${toolCounter}`;
      emit('session.step.started', { sessionID: sessionId });
      emit('session.tool.input.started', { sessionID: sessionId, id, name });
      emit('session.tool.called', { sessionID: sessionId, id, input, executed: true });
    },
    question(sessionId, formId, question) {
      emit('form.created', {
        form: { id: formId, sessionID: sessionId, title: '', fields: [{ key: 'q0', title: 'Lane', description: question, type: 'string', custom: true }] },
      });
    },
    permission(sessionId, requestId, command) {
      emit('permission.asked', {
        id: requestId,
        sessionID: sessionId,
        action: 'Bash',
        resources: [command],
        metadata: { input: { command } },
        message: command,
      });
    },
    finish(sessionId, text) {
      const session = sessions.get(sessionId);
      session.status = 'idle';
      session.lastText = text;
      emit('session.execution.succeeded', { sessionID: sessionId });
    },
    close: async () => {
      for (const res of streams) res.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};

const connectClient = async (url) => {
  const ws = new WebSocket(url);
  const client = { ws, messages: [], audioFrames: [], audioAt: [] };
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      client.audioFrames.push(data);
      client.audioAt.push(Date.now());
      return;
    }
    client.messages.push({ ...JSON.parse(data.toString()), at: Date.now() });
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  client.say = (message) => ws.send(JSON.stringify(message));
  client.speak = () => ws.send(Buffer.alloc(3200));
  client.of = (type) => client.messages.filter((message) => message.type === type);
  client.finals = (role) => client.of('transcript').filter((message) => message.final && (!role || message.role === role));
  client.lastState = () => client.of('state').at(-1);
  client.say({ type: 'hello', clientId: 'e2e', platform: 'web' });
  await waitFor(() => client.of('state').length > 0);
  return client;
};

const running = [];

/**
 * Two hosts ("local" with the manager, "pi5" with the gate project), the real host registry, job store,
 * manager and broker, the real Gemini Live client against the fake Gemini server, and a real WebSocket
 * client. Voice turns are queued: the next microphone burst gets the next scripted Gemini answer.
 */
const setup = async ({ silenceTimeoutSec = 30, decisions = [], msi } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-e2e-'));
  const decisionQueue = [...decisions];
  const local = await startFakeHost({
    hostId: 'local',
    projects: [],
    decide: async (prompt) => {
      if (prompt.includes('işi bitti')) return SUMMARY;
      if (prompt.includes('Vega ile konuşma bitti')) return decisionText({ memory: { card: 'Gate logları konuşuldu.', threads: '' } });
      return decisionText(decisionQueue.shift() ?? { say: 'Bunu anlayamadım.', actions: [] });
    },
  });
  const pi5 = await startFakeHost({ hostId: 'pi5', projects: [{ id: 'gate', label: 'gate', path: GATE_DIR }] });
  const msiHost = msi && (await startFakeHost({ hostId: 'msi', projects: [], ...msi }));

  const voiceTurns = [];
  const fake = await startFakeGeminiServer({
    script: {
      onText: (text) => {
        if (/durum/i.test(text)) return { toolCall: { name: 'status' } };
        return { toolCall: { name: 'delegate', args: { request: text } } };
      },
      onAudio: () => voiceTurns.shift() ?? { transcript: 'hmm', reply: 'Efendim?' },
      onToolResponse: ({ name, response }) => {
        if (name === 'delegate') return undefined;
        if (name === 'list_sessions') return response.sessions.map((session) => `${session.host}: ${session.title}, ${session.state}`).join('. ');
        if (name === 'session_detail') return response.question.fields.map((field) => `${field.n}. ${field.question} ${field.options.join(' / ')}`).join(' ');
        if (name === 'status') return response.summary;
        return response.ok ? 'Tamam.' : response.reason;
      },
    },
  });

  const hosts = createHostRegistry({
    hosts: [
      { id: 'local', label: 'Mac', url: local.url },
      { id: 'pi5', label: 'Pi5', url: pi5.url },
      ...(msiHost ? [{ id: 'msi', label: 'MSI', url: msiHost.url }] : []),
    ],
  });
  const manager = createManager({ hosts, directory: dir, stateFile: path.join(dir, 'manager.json') });
  const notifications = [];
  const honestyLogPath = path.join(dir, 'honesty.log');
  const broker = createBroker({
    createGemini: createGeminiLiveSession,
    createNarrator: (deps) => createNarrator({ ...deps, thresholds: { progressMs: 300, longMs: 60000 } }),
    jobs: createJobStore({ persistPath: path.join(dir, 'jobs.json') }),
    hosts,
    manager,
    settings: () => ({ silenceTimeoutSec, voice: 'en-us-enya', model: 'gemini-4-live', voiceApprovable: [], criticalPatterns: [], hostLogos: {}, hostLabels: {} }),
    getApiKey: () => 'e2e-key',
    notify: (title, body) => notifications.push({ title, body }),
    geminiUrl: fake.url,
    honestyLogPath,
    logger: { warn: () => {}, info: () => {} },
  });

  const wsServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wsServer.on('connection', (socket) => broker.attachClient(socket));
  await new Promise((resolve) => wsServer.once('listening', resolve));
  const wsUrl = `ws://127.0.0.1:${wsServer.address().port}/api/vega/ws`;

  const env = { local, pi5, msi: msiHost, fake, hosts, broker, manager, notifications, voiceTurns, honestyLogPath, wsServer, clients: [] };
  env.connect = async () => {
    const client = await connectClient(wsUrl);
    env.clients.push(client);
    return client;
  };
  env.narration = () => env.clients.flatMap((client) => client.finals('narrator').map((message) => message.text));
  running.push(env);
  await waitFor(() => local.streamCount() === 1 && pi5.streamCount() === 1 && (!msiHost || msiHost.streamCount() === 1));
  return env;
};

const quiet = async (client) => {
  await waitFor(() => client.lastState()?.state === 'listening');
  await new Promise((resolve) => setTimeout(resolve, 1600));
};

const GATE_DECISION = {
  say: '',
  actions: [{ type: 'session.create', host: 'pi5', directory: GATE_DIR, title: 'Gate logları', prompt: 'logs/gate.log dosyasını oku, hataları söyle.' }],
};

const startGateJob = async (env, client) => {
  const before = env.pi5.jobSends().length;
  client.say({ type: 'text', text: "Pi5'te gate loglarına bak" });
  await waitFor(() => env.pi5.jobSends().length === before + 1);
  const sessionId = env.pi5.jobSends()[before].sessionId;
  await waitFor(() => client.of('jobs').at(-1)?.jobs.some((job) => job.sessionId === sessionId));
  return { sessionId, job: client.of('jobs').at(-1).jobs.find((job) => job.sessionId === sessionId) };
};

afterEach(async () => {
  for (const env of running.splice(0)) {
    for (const client of env.clients) client.ws.terminate();
    await env.broker.stop();
    env.hosts.stop();
    await new Promise((resolve) => env.wsServer.close(resolve));
    await env.fake.close();
    await env.local.close();
    await env.pi5.close();
    await env.msi?.close();
  }
});

describe('Vega end to end', () => {
  it("opens a restricted session on the remote host for 'Pi5'te gate loglarına bak', narrates it and speaks the summary", async () => {
    const env = await setup({ decisions: [GATE_DECISION] });
    const client = await env.connect();

    const { sessionId, job } = await startGateJob(env, client);

    expect(env.pi5.sessions.get(sessionId).permissionMode).toBe('manual');
    expect(env.pi5.jobSends()[0].prompt).toBe('logs/gate.log dosyasını oku, hataları söyle.');
    expect(job).toMatchObject({ hostId: 'pi5', hostLabel: 'Pi5', title: 'Gate logları', status: 'running' });
    const managerSession = env.local.sessions.get(env.manager.sessionId);
    expect(managerSession).toMatchObject({ model: { providerID: 'anthropic', id: 'opus' }, permissionMode: 'manual' });

    env.pi5.tool(sessionId, 'Read', { file_path: `${GATE_DIR}/logs/gate.log` });
    await waitFor(() => env.narration().length >= 2);
    env.pi5.finish(sessionId, 'Bir hata var: lane 2 röle zaman aşımı, yeniden denemede düzelmiş.');

    await waitFor(() => client.finals('vega').some((message) => message.text === SUMMARY));
    expect(client.of('jobs').at(-1).jobs[0].status).toBe('done');
    const narration = env.narration();
    expect(new Set(narration).size).toBe(narration.length);
    expect(fs.existsSync(env.honestyLogPath)).toBe(false);
  });

  it('speaks the manager\'s answer to a request it cannot run and listens again', async () => {
    const env = await setup();
    const client = await env.connect();

    client.say({ type: 'text', text: 'bana bir şiir oku' });

    await waitFor(() => client.finals('vega').some((message) => message.text === 'Bunu anlayamadım.'));
    await waitFor(() => client.lastState()?.state === 'listening');
    expect(env.pi5.jobSends()).toEqual([]);
  });

  it("answers 'durum ne' from the job list in under a second without asking the manager", async () => {
    const env = await setup({ decisions: [GATE_DECISION] });
    const client = await env.connect();
    await startGateJob(env, client);
    await quiet(client);
    const managerCalls = env.local.sends.length;

    const askedAt = Date.now();
    client.say({ type: 'text', text: 'durum ne' });

    await waitFor(() => client.finals('vega').some((message) => message.text.includes('1 iş sürüyor')));
    const answer = client.finals('vega').find((message) => message.text.includes('1 iş sürüyor'));
    expect(answer.at - askedAt).toBeLessThan(1000);
    expect(answer.text).toBe('1 iş sürüyor: Gate logları (Pi5).');
    expect(env.local.sends.length).toBe(managerCalls);
  });

  it("reads the agent's question aloud and sends the spoken answer to the form", async () => {
    const env = await setup({ decisions: [GATE_DECISION] });
    const client = await env.connect();
    const { sessionId, job } = await startGateJob(env, client);
    await quiet(client);

    env.pi5.question(sessionId, 'form-1', 'Hangi şeride bakayım?');
    await waitFor(() => env.narration().includes('Bir sorusu var: Hangi şeride bakayım? Ne diyeyim?'));
    expect(client.of('pending').at(-1).item).toMatchObject({ id: 'form-1', jobId: job.id, kind: 'form', title: 'Hangi şeride bakayım?' });
    await quiet(client);

    env.voiceTurns.push({ transcript: 'ikinci şerit', toolCall: { name: 'answer_pending', args: { answer: 'lane 2' } } });
    client.speak();

    await waitFor(() => env.pi5.replies.length === 1);
    expect(env.pi5.replies[0]).toEqual({ sessionId, kind: 'form', itemId: 'form-1', body: { answer: { q0: 'lane 2' }, origin: { via: { app: 'vega', host: expect.any(String) } } } });
    await waitFor(() => client.of('pending').at(-1).item === null);
  });

  it('approves a normal permission by voice, refuses a critical one by voice and takes it from the screen', async () => {
    const env = await setup({ decisions: [GATE_DECISION] });
    const client = await env.connect();
    const { sessionId, job } = await startGateJob(env, client);
    await quiet(client);

    env.pi5.permission(sessionId, 'perm-1', 'tail -n 50 logs/gate.log');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'perm-1');
    expect(client.of('pending').at(-1).item).toMatchObject({ kind: 'permission', critical: false, detail: 'tail -n 50 logs/gate.log' });
    await quiet(client);
    env.voiceTurns.push({ transcript: 'evet', toolCall: { name: 'approve_pending', args: { decision: 'approve' } } });
    client.speak();
    await waitFor(() => env.pi5.replies.length === 1);
    expect(env.pi5.replies[0]).toEqual({ sessionId, kind: 'permission', itemId: 'perm-1', body: { decision: 'once' } });
    await waitFor(() => client.finals('vega').some((message) => message.text === 'Tamam.'));

    env.pi5.permission(sessionId, 'perm-2', 'rm -rf logs/old');
    await waitFor(() => client.of('pending').at(-1)?.item?.id === 'perm-2');
    expect(client.of('pending').at(-1).item).toMatchObject({ critical: true, irreversible: true });
    await quiet(client);
    env.voiceTurns.push({ transcript: 'evet sil', toolCall: { name: 'approve_pending', args: { decision: 'approve' } } });
    client.speak();
    await waitFor(() => client.finals('vega').some((message) => message.text === 'ekrandan onay gerekiyor'));
    expect(env.pi5.replies).toHaveLength(1);

    client.say({ type: 'approve', jobId: job.id, itemId: 'perm-2', decision: 'approve' });
    await waitFor(() => env.pi5.replies.length === 2);
    expect(env.pi5.replies[1]).toEqual({ sessionId, kind: 'permission', itemId: 'perm-2', body: { decision: 'once' } });
  });

  it('sleeps through a long job with Gemini closed, wakes when it ends, and notifies when nobody is connected', async () => {
    const env = await setup({ silenceTimeoutSec: 0.5, decisions: [GATE_DECISION, GATE_DECISION] });
    const client = await env.connect();
    const { sessionId } = await startGateJob(env, client);

    await waitFor(() => client.lastState()?.state === 'asleep', 8000);
    await waitFor(() => env.fake.connections === 0, 500);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(env.fake.connections).toBe(0);
    const setupsBefore = env.fake.received.filter((message) => message.setup).length;

    env.pi5.finish(sessionId, 'Bir hata var, düzelmiş.');
    await waitFor(() => client.finals('vega').some((message) => message.text === SUMMARY), 8000);
    const resumed = env.fake.received.filter((message) => message.setup).slice(setupsBefore);
    expect(resumed.length).toBeGreaterThan(0);
    expect(resumed[0].setup.sessionResumption.handle).toMatch(/^h-/);
    expect(env.notifications).toEqual([]);

    const second = await startGateJob(env, client);
    client.ws.close();
    await waitFor(() => env.wsServer.clients.size === 0);
    env.pi5.finish(second.sessionId, 'Hata yok.');
    await waitFor(() => env.notifications.length === 1);
    expect(env.notifications[0]).toEqual({ title: 'Vega', body: 'Gate logları bitti' });
  });

  it("finds the question an MSI session is waiting on, asks it, and on approval sends the answer so the session goes on", async () => {
    const ashbound = { id: 'ash-0680019f', title: 'Ashbound Görev Listesi', directory: 'C:/Users/dev/Documents/agentdocs', state: 'waiting-input', permissionMode: 'manual', lastText: 'L2 hazır, karar bekliyorum.' };
    const env = await setup({ msi: { others: [ashbound], forms: [ashboundForm()] } });
    const client = await env.connect();
    client.say({ type: 'wake' });
    await quiet(client);

    env.voiceTurns.push({ transcript: 'aktif oturumları listele', toolCall: { name: 'list_sessions', args: {} } });
    client.speak();
    await waitFor(() => client.finals('vega').some((message) => message.text.includes('MSI: Ashbound Görev Listesi, soru bekliyor')));
    await quiet(client);

    env.voiceTurns.push({ transcript: 'Ashbound ne soruyor', toolCall: { name: 'session_detail', args: { session: 'Ashbound', host: 'MSI' } } });
    client.speak();
    await waitFor(() => client.finals('vega').some((message) => message.text.includes("1. L2 entegrasyonu hazır. Master'a alayım mı?")));
    await quiet(client);

    const answers = [{ question: '1', choices: ['dalda bekletelim'] }, { question: '2', choices: ['cadı dövüşü', 'L2 görsel'] }, { question: '3', choices: ['kaldır'] }];
    env.voiceTurns.push({ transcript: 'dalda bekletelim, cadı ve görsel, kaldır', toolCall: { name: 'answer_question', args: { session: 'Ashbound', host: 'MSI', answers } } });
    client.speak();
    await waitFor(() => client.finals('vega').some((message) => message.text === 'ekrandan onay bekliyor'));
    const card = client.of('pending').at(-1).item;
    expect(card).toMatchObject({ jobId: 'vega', kind: 'permission', critical: true, irreversible: true, title: 'MSI · Ashbound Görev Listesi sorusuna cevap' });
    expect(env.msi.replies).toEqual([]);

    client.say({ type: 'approve', jobId: 'vega', itemId: card.id, decision: 'approve', scope: 'conversation', conversationId: client.lastState().conversationId, method: 'faceid' });
    await waitFor(() => env.msi.replies.length === 1);
    expect(env.msi.replies[0]).toEqual({
      sessionId: 'ash-0680019f',
      kind: 'form',
      itemId: 'form-1',
      body: { answer: { q0: 'Dalda bekletelim', q1: ['Cadı dövüşü incelemesi', 'L2 görsel 2. tur'], q2: 'Kaldır' }, origin: { via: { app: 'vega', host: expect.any(String) } } },
    });
    await waitFor(() => env.narration().includes("Ashbound Görev Listesi oturumuna 'Dalda bekletelim; Cadı dövüşü incelemesi, L2 görsel 2. tur; Kaldır' diyorum."));
    expect(client.lastState().autoApprove).toBe(false);
    await quiet(client);

    env.voiceTurns.push({ transcript: 'şimdi ne durumda', toolCall: { name: 'list_sessions', args: { host: 'MSI', state: 'all' } } });
    client.speak();
    await waitFor(() => client.finals('vega').some((message) => message.text.includes('MSI: Ashbound Görev Listesi, çalışıyor')));
  });
});

const BRAIN_REPLY = "Pi5'te gate loglarında hata yok. **Son hata** dün akşam düzelmiş.\n<ekran>/srv/gate/logs/gate.log</ekran>";
const LOUD_MS = 400;
const QUIET_MS = 700;

const loudChunk = () => {
  const chunk = Buffer.alloc(3200);
  for (let offset = 0; offset < chunk.length; offset += 2) chunk.writeInt16LE(6000, offset);
  return chunk;
};

/** A local transcriber that hears the next queued sentence each time an utterance is committed. */
const fakeTranscriber = (sentences) => {
  const transcriber = new EventEmitter();
  transcriber.appendPcm16 = () => {};
  transcriber.commit = () => setImmediate(() => transcriber.emit('transcript', { transcript: sentences.shift() ?? '' }));
  transcriber.close = () => {};
  return transcriber;
};

/** Gemini text-to-speech over a fake fetch: every request is recorded and answered with 100 ms of 24 kHz audio. */
const fakeTtsFetch = (requests) => async (url, init) => {
  requests.push(JSON.parse(init.body).contents[0].parts[0].text);
  const audio = { mimeType: 'audio/L16;rate=24000', data: Buffer.alloc(4800, 1).toString('base64') };
  return new Response(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: audio }] } }] })}\r\n\r\n`);
};

const brainRunning = [];

const setupBrain = async ({ sentences }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-e2e-brain-'));
  const local = await startFakeHost({ hostId: 'local', projects: [] });
  const hosts = createHostRegistry({ hosts: [{ id: 'local', label: 'Mac', url: local.url }] });
  const ttsRequests = [];
  const speechOut = createSpeechOut({
    voiceStages: createVoiceStages({ title: 'Konuşma', stages: () => [{ id: 'google', label: 'Google' }] }),
    voices: { google: { speak: createGeminiTtsStream({ apiKey: 'e2e-key', fetchImpl: fakeTtsFetch(ttsRequests) }), warms: true } },
  });
  const brain = createBrain({
    hosts,
    homeFor: async () => null,
    accountFor: async () => undefined,
    directory: dir,
    permissionModeFor: () => ({ permissionMode: 'auto' }),
  });
  const auditPath = path.join(dir, 'audit.log');
  const broker = createBroker({
    createFallback: () => createFallbackVoiceSession({ openTranscriber: async () => fakeTranscriber(sentences), synthesize: speechOut.speak, logger: { warn: () => {}, info: () => {} } }),
    brain,
    speechOut,
    createNarrator: (deps) => createNarrator({ ...deps, thresholds: { progressMs: 3500, longMs: 60000 } }),
    jobs: createJobStore({ persistPath: path.join(dir, 'jobs.json') }),
    hosts,
    manager: createManager({ hosts, directory: dir, stateFile: path.join(dir, 'manager.json') }),
    settings: () => ({ silenceTimeoutSec: 30, voiceEngine: 'auto', voiceApprovable: [], criticalPatterns: [], hostLogos: {}, hostLabels: {} }),
    getApiKey: () => null,
    notify: () => {},
    honestyLogPath: path.join(dir, 'honesty.log'),
    auditLogPath: auditPath,
    logger: { warn: () => {}, info: () => {} },
  });
  const wsServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wsServer.on('connection', (socket) => broker.attachClient(socket));
  await new Promise((resolve) => wsServer.once('listening', resolve));
  const env = { local, hosts, broker, brain, ttsRequests, wsServer, auditPath, clients: [] };
  brainRunning.push(env);
  await waitFor(() => local.streamCount() === 1);
  const client = await connectClient(`ws://127.0.0.1:${wsServer.address().port}/api/vega/ws`);
  env.clients.push(client);
  client.say({ type: 'wake' });
  await waitFor(() => client.lastState()?.state === 'listening');
  return { env, client };
};

/** Speech as the microphone sends it: loud 100 ms frames, then the silence that ends the utterance. */
const speakSentence = async (client) => {
  for (let ms = 0; ms < LOUD_MS; ms += 100) client.ws.send(loudChunk());
  for (let ms = 0; ms < QUIET_MS; ms += 100) client.speak();
  return Date.now();
};

describe('Vega end to end with the brain session', () => {
  afterEach(async () => {
    for (const env of brainRunning.splice(0)) {
      for (const client of env.clients) client.ws.terminate();
      await env.broker.stop();
      env.hosts.stop();
      await new Promise((resolve) => env.wsServer.close(resolve));
      await env.local.close();
    }
  });

  it('acknowledges a spoken sentence at once, sends it to a Vega session and reads its spoken part with Gemini', async () => {
    const { env, client } = await setupBrain({ sentences: ["Pi5'te gate loglarına bak"] });

    const endedAt = await speakSentence(client);

    await waitFor(() => env.local.sends.length === 1);
    const [send] = env.local.sends;
    const brainSession = env.local.sessions.get(send.sessionId);
    expect(brainSession.model).toMatchObject({ providerID: 'anthropic', id: 'opus' });
    expect(brainSession).toMatchObject({ permissionMode: 'auto', guarded: true });
    expect(send.prompt.endsWith("\n\nPi5'te gate loglarına bak")).toBe(true);
    await waitFor(() => client.audioFrames.length > 0);
    expect(client.audioAt[0] - endedAt).toBeLessThan(1000);
    expect(env.ttsRequests).toEqual(ACK_LINES);

    env.local.finish(send.sessionId, BRAIN_REPLY);

    const spoken = "Pi5'te gate loglarında hata yok. Son hata dün akşam düzelmiş.";
    await waitFor(() => client.finals('vega').some((message) => message.source === 'brain'));
    const reply = client.finals('vega').find((message) => message.source === 'brain');
    expect(reply).toMatchObject({ text: spoken, screen: '/srv/gate/logs/gate.log' });
    expect(env.ttsRequests.join(' ')).not.toMatch(/\*\*|\/srv|<ekran>/);
    expect(env.ttsRequests.slice(ACK_LINES.length).join(' ').replace(/\s+/g, ' ')).toBe(spoken);
    const audit = fs.readFileSync(env.auditPath, 'utf8');
    expect(audit).toContain('speech_sanitized');
    expect(audit).not.toContain('read_mismatch');
  });
});

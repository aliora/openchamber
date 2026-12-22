#!/usr/bin/env node
// End-to-end run of Vega against two real, isolated OpenChamber servers and the fake Gemini server.
// The "local" server plays this Mac, the "remote" one plays Pi5 (reached through vega-hosts.json).
// Agent jobs are real sessions on the remote server, on the model given by --job-model.
//
// Usage: node scripts/vega-e2e.mjs --root <empty dir on a scratch disk> [--out metrics.json]
//          [--local-port 3101] [--remote-port 3102] [--gemini-port 3109] [--job-model anthropic/haiku] [--serve]
// Default: the broker runs in this process with the manager's answers scripted at its HTTP boundary.
// VEGA_E2E_REAL_MANAGER=1: one scenario through the local server's own /api/vega/ws and its real
// manager session (costs a few turns of the manager model). --serve only starts the servers and waits.
// --fallback: no Gemini key, so the local server runs the fallback engine (local Whisper, the small model,
// macOS say); spoken requests are Yelda WAVs streamed in real time, and the real manager picks the jobs.
// --gemini-live: the same spoken turns against the real Gemini Live API (Vertex AI by default), with the key
// from GEMINI_VERTEX_API_KEY in this process's environment; "durum ne" is asked --status-repeats times.
// --audio-dir keeps every line Vega spoke as a WAV there.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import WebSocket, { WebSocketServer } from 'ws';

import { pcm16ToWav } from '../server/lib/dictation/audio.js';
import { FALLBACK_SWITCH_LINE, createBroker } from '../server/lib/vega/broker.js';
import { startFakeGeminiServer } from '../server/lib/vega/fake-gemini-server.js';
import { createGeminiLiveSession } from '../server/lib/vega/gemini-live.js';
import { createHostRegistry, readVegaHosts } from '../server/lib/vega/hosts.js';
import { readWavPcm16 } from '../server/lib/vega/fallback-speech.js';
import { createJobStore } from '../server/lib/vega/jobs.js';
import { createManager } from '../server/lib/vega/manager.js';
import { readVegaSettings } from '../server/lib/vega/settings.js';

const { values: options } = parseArgs({
  options: {
    root: { type: 'string' },
    out: { type: 'string' },
    'local-port': { type: 'string', default: '3101' },
    'remote-port': { type: 'string', default: '3102' },
    'gemini-port': { type: 'string', default: '3109' },
    'job-model': { type: 'string', default: 'anthropic/haiku' },
    serve: { type: 'boolean', default: false },
    fallback: { type: 'boolean', default: false },
    'gemini-live': { type: 'boolean', default: false },
    'status-repeats': { type: 'string', default: '1' },
    'audio-dir': { type: 'string' },
  },
});
if (!options.root) {
  console.error('--root is required');
  process.exit(2);
}

const ROOT = path.resolve(options.root);
const OUT = path.resolve(options.out ?? path.join(ROOT, 'F2-metrics.json'));
const LOCAL_PORT = Number(options['local-port']);
const REMOTE_PORT = Number(options['remote-port']);
const GEMINI_PORT = Number(options['gemini-port']);
const FALLBACK = options.fallback;
const GEMINI_LIVE = options['gemini-live'];
const VOICE_ENGINE = FALLBACK ? 'fallback' : GEMINI_LIVE ? 'gemini' : null;
const STATUS_REPEATS = Number(options['status-repeats']);
const REAL_MANAGER = process.env.VEGA_E2E_REAL_MANAGER === '1' || Boolean(VOICE_ENGINE);
const AUDIO_DIR = options['audio-dir'] ? path.resolve(options['audio-dir']) : null;
const WEB_DIR = path.resolve(import.meta.dirname, '..');
const GATE_DIR = path.join(ROOT, 'work', 'pi5-gate');
const JOB_TIMEOUT_MS = 120000;

const PROMPTS = {
  gate: 'Read logs/gate.log with the Read tool and tell me in one short Turkish sentence whether there are errors.',
  question:
    'Use the AskUserQuestion tool to ask me which lane to check, with the options "lane 1" and "lane 2". Then answer in one short sentence naming the lane I chose. Do not run any other tool.',
  permissions:
    'Run exactly two Bash tool calls, one command each and nothing else: first `touch logs/voice-ok.txt`, then `mkdir -p logs/screen-ok`. Then reply with one word: bitti.',
  long: 'Run the Bash command `sleep 45` as a single Bash tool call (it is harmless). Then reply with one word: bitti.',
};

const REQUESTS = [
  { match: /gate loglar/i, prompt: PROMPTS.gate, title: 'Gate logları' },
  { match: /şeri[dt]/i, prompt: PROMPTS.question, title: 'Şerit sorusu' },
  { match: /izin/i, prompt: PROMPTS.permissions, title: 'İzinli komutlar' },
  { match: /uzun/i, prompt: PROMPTS.long, title: 'Uzun iş' },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (predicate, timeoutMs, label) => {
  console.log(`  waiting: ${label}`);
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await sleep(25);
  }
};

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

const median = (values) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const prepareFixture = () => {
  const localData = path.join(ROOT, 'local-data');
  const remoteData = path.join(ROOT, 'pi5-data');
  // Pre-creating these keeps the server from copying the user's own projects and speech models in.
  for (const data of [localData, remoteData]) {
    for (const entry of ['projects', 'themes', 'speech-models']) fs.mkdirSync(path.join(data, entry), { recursive: true });
  }
  fs.mkdirSync(path.join(GATE_DIR, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'work', 'mac-sample'), { recursive: true });
  fs.writeFileSync(
    path.join(GATE_DIR, 'logs', 'gate.log'),
    [
      '2026-12-19 22:58:01 INFO  gate-api  started on :8080',
      '2026-12-19 23:04:40 WARN  plate-reader  low confidence plate 34ABC123 (0.61)',
      '2026-12-19 23:10:05 ERROR barrier-ctl  relay timeout on lane 2 (retry 1/3)',
      '2026-12-19 23:10:07 INFO  barrier-ctl  relay ok on lane 2',
      '',
    ].join('\n'),
  );
  fs.rmSync(path.join(GATE_DIR, 'logs', 'voice-ok.txt'), { force: true });
  fs.rmSync(path.join(GATE_DIR, 'logs', 'screen-ok'), { recursive: true, force: true });
  const jobModel = options['job-model'];
  writeJson(path.join(remoteData, 'settings.json'), {
    defaultModel: jobModel,
    projects: [{ id: 'gate', path: GATE_DIR, label: 'gate' }],
  });
  writeJson(path.join(localData, 'settings.json'), {
    vegaEnabled: true,
    vegaVoiceEngine: 'auto',
    vegaSilenceTimeoutSec: 15,
    vegaVoiceApprovable: ['touch'],
    defaultModel: jobModel,
    projects: [{ id: 'mac-sample', path: path.join(ROOT, 'work', 'mac-sample'), label: 'mac-sample' }],
  });
  writeJson(path.join(localData, 'vega-hosts.json'), [{ id: 'pi5', label: 'Pi5', url: `http://127.0.0.1:${REMOTE_PORT}` }]);
  return { localData, remoteData };
};

const portIsFree = (port) =>
  fetch(`http://127.0.0.1:${port}/health`).then(
    () => false,
    () => true,
  );

const startServer = async (name, port, dataDir, extraEnv = {}) => {
  if (!(await portIsFree(port))) throw new Error(`port ${port} is already in use`);
  const logFile = path.join(ROOT, 'logs', `${name}-${port}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = fs.openSync(logFile, 'w');
  const child = spawn(process.env.BUN ?? 'bun', ['server/index.js', '--port', String(port)], {
    cwd: WEB_DIR,
    env: { ...process.env, OPENCHAMBER_DATA_DIR: dataDir, OPENCHAMBER_RELAY_HOST: 'off', ...extraEnv },
    stdio: ['ignore', log, log],
  });
  fs.writeFileSync(path.join(ROOT, 'logs', `${name}-${port}.pid`), String(child.pid));
  const started = Date.now();
  while (Date.now() - started < 60000) {
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((res) => res.json()).catch(() => null);
    if (health?.isOpenCodeReady) return child;
    if (child.exitCode !== null) throw new Error(`${name} exited early, see ${logFile}`);
    await sleep(500);
  }
  child.kill('SIGTERM');
  throw new Error(`${name} did not become ready, see ${logFile}`);
};

const stopServer = async (child) => {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  const started = Date.now();
  while (child.exitCode === null && Date.now() - started < 10000) await sleep(100);
  if (child.exitCode === null) child.kill('SIGKILL');
};

const startGemini = (voiceTurns) =>
  startFakeGeminiServer({
    port: GEMINI_PORT,
    script: {
      onText: (text) => (/durum/i.test(text) ? { toolCall: { name: 'status' } } : { toolCall: { name: 'delegate', args: { request: text } } }),
      onAudio: () => voiceTurns.shift() ?? { transcript: 'hmm', reply: 'Efendim?' },
      onToolResponse: ({ name, response }) => {
        if (name === 'delegate') return undefined;
        if (name === 'status') return response.summary;
        return response.ok ? 'Tamam.' : response.reason;
      },
    },
  });

const connectClient = async (url) => {
  const ws = new WebSocket(url);
  const client = { ws, messages: [], audioAt: [], audio: [] };
  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      client.audioAt.push(Date.now());
      client.audio.push({ at: Date.now(), chunk: Buffer.from(data) });
    }
    else client.messages.push({ ...JSON.parse(data.toString()), at: Date.now() });
  });
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  client.say = (message) => ws.send(JSON.stringify(message));
  client.speak = () => ws.send(Buffer.alloc(3200));
  client.of = (type) => client.messages.filter((message) => message.type === type);
  client.finals = (role) => client.of('transcript').filter((message) => message.final && (!role || message.role === role));
  client.state = () => client.of('state').at(-1)?.state;
  client.jobs = () => client.of('jobs').at(-1)?.jobs ?? [];
  client.pending = () => client.of('pending').at(-1)?.item ?? null;
  client.firstAudioAfter = (at) => client.audioAt.find((time) => time >= at);
  client.say({ type: 'hello', clientId: 'vega-e2e', platform: 'web' });
  await waitFor(() => client.of('state').length > 0, 5000, 'first state');
  return client;
};

const managerAnswer = (prompt) => {
  if (prompt.includes('işi bitti')) {
    const result = prompt.match(/<<<VERI\n([\s\S]*?)\nVERI>>>/)?.[1]?.trim() ?? '';
    return `İş bitti. ${result.split('\n')[0].slice(0, 200)}`;
  }
  if (prompt.includes('Vega ile konuşma bitti')) return '```json\n{"memory":{"card":"","threads":""}}\n```';
  const request = prompt.match(/Kullanıcının sözü:\n[\s\S]*?<<<VERI\n([\s\S]*?)\nVERI>>>/)?.[1] ?? '';
  const known = REQUESTS.find((entry) => entry.match.test(request));
  const decision = known
    ? { say: '', actions: [{ type: 'session.create', host: 'pi5', directory: GATE_DIR, title: known.title, prompt: known.prompt }] }
    : { say: 'Bunu anlayamadım.', actions: [{ type: 'none' }] };
  return `\`\`\`json\n${JSON.stringify(decision)}\n\`\`\``;
};

/** The manager's own code against the real local server, with only its turn answers scripted. */
const scriptedManagerHosts = (hosts, managerCalls) => ({
  ...hosts,
  execute: async (hostId, action, input) => {
    if (action !== 'session.send' || !input.wait) return hosts.execute(hostId, action, input);
    managerCalls.push({ at: Date.now(), prompt: input.prompt.slice(0, 120) });
    return { lastAssistantMessage: { text: managerAnswer(input.prompt) } };
  },
});

const startInProcessBroker = async ({ localData, fake }) => {
  const vegaDir = path.join(ROOT, 'script-broker');
  fs.rmSync(vegaDir, { recursive: true, force: true });
  fs.mkdirSync(vegaDir, { recursive: true });
  const settings = readVegaSettings(JSON.parse(fs.readFileSync(path.join(localData, 'settings.json'), 'utf8')));
  const hosts = createHostRegistry({
    hosts: [{ id: 'local', label: 'Mac', url: `http://127.0.0.1:${LOCAL_PORT}` }, ...(await readVegaHosts(localData))],
  });
  const managerCalls = [];
  const notifications = [];
  const manager = createManager({
    hosts: scriptedManagerHosts(hosts, managerCalls),
    directory: vegaDir,
    stateFile: path.join(vegaDir, 'manager.json'),
  });
  const honestyLogPath = path.join(vegaDir, 'honesty.log');
  const broker = createBroker({
    createGemini: createGeminiLiveSession,
    jobs: createJobStore({ persistPath: path.join(vegaDir, 'jobs.json') }),
    hosts,
    manager,
    settings: () => settings,
    getApiKey: () => 'fake-e2e-key',
    notify: (title, body) => {
      const entry = { at: Date.now(), title, body };
      notifications.push(entry);
      void fetch(`http://127.0.0.1:${LOCAL_PORT}/api/notifications/emit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body, tag: 'vega' }),
      }).then(
        (res) => {
          entry.httpStatus = res.status;
        },
        (error) => {
          entry.error = error.message;
        },
      );
    },
    geminiUrl: fake.url,
    honestyLogPath,
    logger: { warn: (...args) => console.warn(...args) },
  });
  const wsServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wsServer.on('connection', (socket) => broker.attachClient(socket));
  await new Promise((resolve) => wsServer.once('listening', resolve));
  return {
    url: `ws://127.0.0.1:${wsServer.address().port}/api/vega/ws`,
    broker,
    hosts,
    managerCalls,
    notifications,
    honestyLogPath,
    async stop() {
      await broker.stop();
      hosts.stop();
      for (const socket of wsServer.clients) socket.terminate();
      await new Promise((resolve) => wsServer.close(resolve));
    },
  };
};

const quiet = async (client) => {
  await waitFor(() => ['listening', 'asleep'].includes(client.state()), 20000, 'listening or asleep');
  await sleep(1700);
};

const startJob = async (client, text, metrics) => {
  const before = client.jobs().length;
  const sentAt = Date.now();
  client.say({ type: 'text', text });
  await waitFor(() => client.jobs().length > before, 60000, `job for "${text}"`);
  const firstAudio = client.firstAudioAfter(sentAt);
  if (firstAudio) metrics.requestToFirstAudioMs.text.push(firstAudio - sentAt);
  return client.jobs().at(-1);
};

const isFinished = (jobs, jobId) => ['done', 'error'].includes(jobs.find((job) => job.id === jobId)?.status);
const jobFinished = (client, jobId) => () => isFinished(client.jobs(), jobId);
const jobEndedAt = (client, jobId) => client.of('jobs').find((message) => isFinished(message.jobs, jobId))?.at;

const runScenarios = async ({ client, env, fake, voiceTurns, metrics, scenarios }) => {
  const scenario = async (name, fn) => {
    const started = Date.now();
    try {
      const details = await fn();
      scenarios.push({ name, passed: true, durationMs: Date.now() - started, details });
      console.log(`PASS ${name}`);
    } catch (error) {
      scenarios.push({ name, passed: false, durationMs: Date.now() - started, error: error.message });
      console.log(`FAIL ${name}: ${error.message}`);
    }
  };
  const remoteSession = async (sessionId) =>
    (await env.hosts.execute('pi5', 'session.messages', { sessionId, lastAssistant: true })).messages?.at(-1)?.text ?? '';

  await scenario("Pi5'te gate loglarına bak", async () => {
    const job = await startJob(client, "Pi5'te gate loglarına bak", metrics);
    if (job.hostId !== 'pi5') throw new Error(`job went to ${job.hostId}`);
    const session = await fetch(`http://127.0.0.1:${REMOTE_PORT}/api/session/${encodeURIComponent(job.sessionId)}`).then((res) => res.json());
    if (session.data.permissionMode !== 'manual') throw new Error(`permission mode ${session.data.permissionMode}`);
    await waitFor(jobFinished(client, job.id), JOB_TIMEOUT_MS, 'gate job end');
    await waitFor(() => client.finals('vega').some((message) => message.text.startsWith('İş bitti.')), 20000, 'summary');
    return {
      sessionId: job.sessionId,
      model: session.data.model,
      permissionMode: session.data.permissionMode,
      narration: client.finals('narrator').map((message) => message.text),
      summary: client.finals('vega').find((message) => message.text.startsWith('İş bitti.')).text,
      agentAnswer: await remoteSession(job.sessionId),
    };
  });

  await scenario('durum ne', async () => {
    await quiet(client);
    const managerCallsBefore = env.managerCalls.length;
    const sentAt = Date.now();
    client.say({ type: 'text', text: 'durum ne' });
    await waitFor(() => client.finals('vega').some((message) => message.at >= sentAt && /bitti|sürüyor|iş yok/.test(message.text)), 5000, 'status answer');
    const answer = client.finals('vega').find((message) => message.at >= sentAt && /bitti|sürüyor|iş yok/.test(message.text));
    metrics.statusAnswerMs = answer.at - sentAt;
    if (metrics.statusAnswerMs >= 1000) throw new Error(`status took ${metrics.statusAnswerMs} ms`);
    if (env.managerCalls.length !== managerCallsBefore) throw new Error('status reached the manager');
    return { answer: answer.text, ms: metrics.statusAnswerMs, managerCalls: env.managerCalls.length - managerCallsBefore };
  });

  await scenario('soru kartını sesle cevaplama', async () => {
    await quiet(client);
    const job = await startJob(client, "Pi5'te hangi şeride bakacağını bana sor", metrics);
    await waitFor(() => client.pending()?.kind === 'form', JOB_TIMEOUT_MS, 'question');
    const question = client.pending();
    await quiet(client);
    voiceTurns.push({ transcript: 'ikinci şerit', toolCall: { name: 'answer_pending', args: { answer: 'lane 2' } } });
    const spokeAt = Date.now();
    client.speak();
    await waitFor(() => client.firstAudioAfter(spokeAt), 10000, 'voice reply audio');
    metrics.requestToFirstAudioMs.voice.push(client.firstAudioAfter(spokeAt) - spokeAt);
    await waitFor(jobFinished(client, job.id), JOB_TIMEOUT_MS, 'question job end');
    const agentAnswer = await remoteSession(job.sessionId);
    if (!/2/.test(agentAnswer)) throw new Error(`agent did not get "lane 2": ${agentAnswer}`);
    return { question: question.title, agentAnswer };
  });

  await scenario('normal izin sesle onay, kritik izin sesle red + ekrandan onay', async () => {
    await quiet(client);
    const job = await startJob(client, "Pi5'te izinli iki komut çalıştır", metrics);
    await waitFor(() => client.pending()?.kind === 'permission', JOB_TIMEOUT_MS, 'first permission');
    const normal = client.pending();
    if (normal.critical) throw new Error(`"${normal.detail}" was marked critical`);
    await quiet(client);
    voiceTurns.push({ transcript: 'evet', toolCall: { name: 'approve_pending', args: { decision: 'approve' } } });
    client.speak();
    await waitFor(() => client.pending()?.id !== normal.id, 20000, 'normal permission answered');
    await waitFor(() => client.pending()?.kind === 'permission', JOB_TIMEOUT_MS, 'second permission');
    const critical = client.pending();
    if (!critical.critical) throw new Error(`"${critical.detail}" was not critical`);
    await quiet(client);
    voiceTurns.push({ transcript: 'evet onayla', toolCall: { name: 'approve_pending', args: { decision: 'approve' } } });
    const spokeAt = Date.now();
    client.speak();
    await waitFor(() => client.finals('vega').some((message) => message.at >= spokeAt && message.text === 'ekrandan onay gerekiyor'), 10000, 'voice refusal');
    if (client.pending()?.id !== critical.id) throw new Error('critical permission did not stay pending');
    client.say({ type: 'approve', jobId: job.id, itemId: critical.id, decision: 'approve' });
    await waitFor(jobFinished(client, job.id), JOB_TIMEOUT_MS, 'permission job end');
    const touched = fs.existsSync(path.join(GATE_DIR, 'logs', 'voice-ok.txt'));
    const madeDir = fs.existsSync(path.join(GATE_DIR, 'logs', 'screen-ok'));
    if (!touched || !madeDir) throw new Error(`files: voice-ok.txt ${touched}, screen-ok ${madeDir}`);
    return { normal: normal.detail, critical: critical.detail, voiceRefusal: 'ekrandan onay gerekiyor', files: { touched, madeDir } };
  });

  await scenario('uzun iş + uyku + bitince uyanma', async () => {
    await quiet(client);
    const job = await startJob(client, "Pi5'te uzun bir iş başlat", metrics);
    // Claude Code may run `sleep` without asking; when it does ask, the screen answers.
    await waitFor(
      () => {
        const pending = client.pending();
        if (pending?.jobId === job.id) client.say({ type: 'approve', jobId: job.id, itemId: pending.id, decision: 'approve' });
        return client.state() === 'asleep' || jobFinished(client, job.id)();
      },
      60000,
      'asleep',
    );
    const asleepAt = Date.now();
    let connectedSamples = 0;
    let samples = 0;
    while (!jobFinished(client, job.id)() && client.state() === 'asleep') {
      samples += 1;
      if (fake.connections > 0) connectedSamples += 1;
      await sleep(250);
    }
    metrics.asleepObservedSec = (Date.now() - asleepAt) / 1000;
    // The first sample can still see the socket's close handshake, a few milliseconds after the state change.
    metrics.asleepGeminiConnectedSec = Math.max(0, connectedSamples - 1) * 0.25;
    await waitFor(jobFinished(client, job.id), JOB_TIMEOUT_MS, 'long job end');
    const endedAt = jobEndedAt(client, job.id);
    await waitFor(() => client.firstAudioAfter(endedAt), 15000, 'wake audio');
    metrics.wakeAfterJobEndMs = client.firstAudioAfter(endedAt) - endedAt;
    if (metrics.asleepObservedSec < 1) throw new Error('job ended before Vega slept');
    return { asleepSec: metrics.asleepObservedSec, geminiConnectedWhileAsleepSec: metrics.asleepGeminiConnectedSec, wakeAfterJobEndMs: metrics.wakeAfterJobEndMs };
  });

  await scenario('Gemini kopunca yeniden bağlanma', async () => {
    client.say({ type: 'wake' });
    await waitFor(() => client.state() === 'listening' && fake.connections === 1, 10000, 'awake');
    const droppedAt = Date.now();
    fake.dropClients(1011, 'dropped by e2e');
    await waitFor(() => client.of('state').some((message) => message.at > droppedAt && message.state === 'connecting'), 5000, 'reconnecting');
    await waitFor(() => client.state() === 'listening', 15000, 'listening again');
    metrics.reconnectMs = client.of('state').at(-1).at - droppedAt;
    return { reconnectMs: metrics.reconnectMs };
  });

  await scenario('istemci yokken iş bitince bildirim', async () => {
    await quiet(client);
    await startJob(client, "Pi5'te gate loglarına bak", metrics);
    client.ws.close();
    await waitFor(() => env.notifications.length > 0, JOB_TIMEOUT_MS, 'notification');
    await sleep(500);
    const notification = env.notifications[0];
    if (notification.httpStatus !== 200) throw new Error(`notification emit returned ${notification.httpStatus ?? notification.error}`);
    return notification;
  });
};

// Nobody watches this run, so the screen declines what the broker marks critical: the agent picks its own
// commands here, and only the allow-listed ones are worth running unattended.
const answerFromScreen = (client, answered) => {
  const pending = client.pending();
  if (!pending || answered.has(pending.id)) return;
  answered.add(pending.id);
  if (pending.kind === 'form') client.say({ type: 'answer', jobId: pending.jobId, itemId: pending.id, answer: 'lane 2' });
  else client.say({ type: 'approve', jobId: pending.jobId, itemId: pending.id, decision: pending.critical ? 'deny' : 'approve' });
};

const runRealManager = async ({ fake, metrics, scenarios }) => {
  const client = await connectClient(`ws://127.0.0.1:${LOCAL_PORT}/api/vega/ws`);
  const name = "Pi5'te gate loglarına bak (gerçek Yönetici)";
  const started = Date.now();
  const answered = new Set();
  const transcript = () => client.of('transcript').filter((message) => message.final);
  try {
    await waitFor(() => client.of('jobs').length > 0, 5000, 'job list');
    const before = client.jobs().length;
    const sentAt = Date.now();
    client.say({ type: 'text', text: "Pi5'te gate loglarına bak" });
    await waitFor(() => client.jobs().length > before, 180000, 'job from the real manager');
    const job = client.jobs().at(-1);
    const firstAudio = client.firstAudioAfter(sentAt);
    if (firstAudio) metrics.requestToFirstAudioMs.text.push(firstAudio - sentAt);
    await waitFor(
      () => {
        answerFromScreen(client, answered);
        return jobFinished(client, job.id)();
      },
      JOB_TIMEOUT_MS * 2,
      'job end',
    );
    const endedAt = jobEndedAt(client, job.id);
    await waitFor(() => client.finals('vega').some((message) => message.at >= endedAt), 180000, 'summary from the real manager');
    if (job.hostId !== 'pi5') throw new Error(`job went to ${job.hostId}`);
    scenarios.push({
      name,
      passed: true,
      durationMs: Date.now() - started,
      details: { job: client.jobs().find((entry) => entry.id === job.id), screenAnswers: [...answered], transcript: transcript() },
    });
    console.log('PASS real manager');
  } catch (error) {
    scenarios.push({ name, passed: false, durationMs: Date.now() - started, error: error.message, details: { jobs: client.jobs(), transcript: transcript() } });
    console.log(`FAIL real manager: ${error.message}`);
  }
  metrics.geminiConnectionsAtEnd = fake.connections;
  client.ws.close();
  return client;
};

const INPUT_CHUNK_BYTES = 3200;
const FALLBACK_TIMING = /\[vega\] fallback (stt|think|tts) (\d+) ms/g;

const yeldaPcm16k = (text, file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const result = spawnSync('say', ['-v', 'Yelda', '-o', file, '--file-format=WAVE', '--data-format=LEI16@16000', text]);
  if (result.status !== 0) throw new Error(`say failed: ${result.stderr}`);
  return readWavPcm16(fs.readFileSync(file)).pcm;
};

/** A listening client streams its microphone all the time; only silence while nobody speaks. */
const pumpSilence = (client) => {
  const timer = setInterval(() => {
    if (!client.speaking && ['listening', 'thinking', 'speaking'].includes(client.state())) client.ws.send(Buffer.alloc(INPUT_CHUNK_BYTES));
  }, 100);
  return () => clearInterval(timer);
};

// Live runs send 20 ms frames on a clock, so the microphone keeps real-time pace however late a timer fires.
const LIVE_CHUNK_BYTES = 640;

const speakAloud = async (client, pcm, chunkBytes = INPUT_CHUNK_BYTES) => {
  client.speaking = true;
  const chunkMs = chunkBytes / 32;
  const started = Date.now();
  for (let offset = 0, index = 1; offset < pcm.length; offset += chunkBytes, index += 1) {
    client.ws.send(pcm.subarray(offset, offset + chunkBytes));
    await sleep(Math.max(0, started + index * chunkMs - Date.now()));
  }
  client.speaking = false;
  return Date.now();
};

const peakOf = (chunk) => {
  let peak = 0;
  for (let offset = 0; offset + 1 < chunk.length; offset += 2) peak = Math.max(peak, Math.abs(chunk.readInt16LE(offset)));
  return peak;
};

const timingsSince = (logFile, offset) => {
  const timings = {};
  for (const [, stage, ms] of fs.readFileSync(logFile, 'utf8').slice(offset).matchAll(FALLBACK_TIMING)) timings[stage] ??= Number(ms);
  return timings;
};

/** Vega's output split at gaps longer than 400 ms, one WAV per spoken line. */
const writeSpokenLines = (client, dir) => {
  fs.mkdirSync(dir, { recursive: true });
  const lines = [];
  for (const frame of client.audio) {
    const last = lines.at(-1);
    if (last && frame.at - last.endAt < 400) {
      last.chunks.push(frame.chunk);
      last.endAt = frame.at + frame.chunk.length / 48;
    } else {
      lines.push({ at: frame.at, endAt: frame.at + frame.chunk.length / 48, chunks: [frame.chunk] });
    }
  }
  const spokenText = client.of('transcript').filter((message) => message.final && message.role !== 'user');
  return lines.map((line, index) => {
    const file = path.join(dir, `${String(index + 1).padStart(2, '0')}.wav`);
    fs.writeFileSync(file, pcm16ToWav(Buffer.concat(line.chunks), 24000));
    // A spoken line's final transcript arrives when its turn completes, after its first audio frame.
    const text = spokenText.find((message) => message.at >= line.at)?.text ?? null;
    return { file, startedAt: new Date(line.at).toISOString(), seconds: Number((Buffer.concat(line.chunks).length / 48000).toFixed(2)), text };
  });
};

const ensureLocalWhisper = async () => {
  const base = `http://127.0.0.1:${LOCAL_PORT}/api/dictation`;
  await fetch(`${base}/models/whisper-turbo-int8/download`, { method: 'POST' });
  const started = Date.now();
  while (Date.now() - started < 30 * 60 * 1000) {
    const status = await fetch(`${base}/status?provider=local&language=tr&localModel=whisper-turbo-int8`).then((res) => res.json());
    const turbo = status.models?.find((model) => model.id === 'whisper-turbo-int8');
    if (turbo?.installed) return;
    if (turbo?.downloadError) throw new Error(`whisper turbo download failed: ${turbo.downloadError}`);
    await sleep(2000);
  }
  throw new Error('whisper turbo did not download in 30 minutes');
};

const runVoice = async ({ metrics, scenarios }) => {
  const live = VOICE_ENGINE === 'gemini';
  const label = live ? 'gemini' : 'yedek motor';
  if (!live) await ensureLocalWhisper();
  const logFile = path.join(ROOT, 'logs', `local-${LOCAL_PORT}.log`);
  const client = await connectClient(`ws://127.0.0.1:${LOCAL_PORT}/api/vega/ws`);
  const stopPump = pumpSilence(client);
  const answered = new Set();
  const voiceMetrics = { turns: [] };
  metrics[live ? 'live' : 'fallback'] = voiceMetrics;
  const scenario = async (name, fn) => {
    const started = Date.now();
    try {
      scenarios.push({ name, passed: true, durationMs: 0, details: await fn() });
      console.log(`PASS ${name}`);
    } catch (error) {
      scenarios.push({ name, passed: false, error: error.message });
      console.log(`FAIL ${name}: ${error.message}`);
    }
    scenarios.at(-1).durationMs = Date.now() - started;
  };
  const voiceTurn = async (text, slug, answerSeen) => {
    await waitFor(() => client.state() === 'listening', 60000, 'listening');
    await sleep(800);
    const pcm = yeldaPcm16k(text, path.join(ROOT, 'input', `${slug}.wav`));
    const logOffset = fs.statSync(logFile).size;
    const endedAt = await speakAloud(client, pcm, live ? LIVE_CHUNK_BYTES : INPUT_CHUNK_BYTES);
    await waitFor(() => client.firstAudioAfter(endedAt), 30000, `first audio after "${text}"`);
    const turn = {
      text,
      engine: client.of('state').at(-1)?.voiceEngine,
      speechSeconds: pcm.length / 32000,
      speechEndToFirstAudioMs: client.firstAudioAfter(endedAt) - endedAt,
    };
    await waitFor(answerSeen(endedAt), 120000, `answer to "${text}"`);
    Object.assign(turn, timingsSince(logFile, logOffset), {
      heard: client.finals('user').filter((message) => message.at >= endedAt).map((message) => message.text),
    });
    if (turn.engine !== VOICE_ENGINE) throw new Error(`turn ran on the ${turn.engine} engine`);
    voiceMetrics.turns.push(turn);
    return turn;
  };
  try {
    await scenario(live ? 'gemini: uyanınca Gemini dinliyor' : 'yedek motor: uyanınca geçiş cümlesi bir kez', async () => {
      client.say({ type: 'wake' });
      await waitFor(() => client.of('state').some((message) => message.voiceEngine === VOICE_ENGINE && message.state === 'listening'), 60000, `${VOICE_ENGINE} listening`);
      if (!live) await waitFor(() => client.finals('narrator').some((message) => message.text === FALLBACK_SWITCH_LINE), 20000, 'switch line');
      return { state: client.of('state').at(-1) };
    });
    for (let round = 1; round <= STATUS_REPEATS; round += 1) {
      await scenario(`${label}: durum ne${STATUS_REPEATS > 1 ? ` (${round})` : ''}`, async () => {
        const turn = await voiceTurn('Durum ne?', 'durum-ne', (since) => () => client.finals('vega').some((message) => message.at >= since));
        await waitFor(() => client.state() === 'listening', 30000, 'status answer spoken');
        const answer = client.finals('vega').at(-1).text;
        if (!/iş/i.test(answer)) throw new Error(`status answer looks wrong: ${answer}`);
        return { ...turn, answer };
      });
    }
    await scenario(`${label}: Pi5'te gate loglarına bak`, async () => {
      const before = client.jobs().length;
      const turn = await voiceTurn("Pi5'te gate loglarına bak.", 'pi5-gate', () => () => client.jobs().length > before);
      const job = client.jobs().at(-1);
      if (job.hostId !== 'pi5') throw new Error(`job went to ${job.hostId}`);
      await waitFor(
        () => {
          answerFromScreen(client, answered);
          return jobFinished(client, job.id)();
        },
        JOB_TIMEOUT_MS * 2,
        'gate job end',
      );
      const endedAt = jobEndedAt(client, job.id);
      await waitFor(() => client.finals('vega').some((message) => message.at >= endedAt), 180000, 'spoken summary');
      await waitFor(() => client.state() === 'listening', 60000, 'summary spoken');
      return {
        ...turn,
        job: client.jobs().find((entry) => entry.id === job.id),
        narration: client.finals('narrator').map((message) => message.text),
        summary: client.finals('vega').find((message) => message.at >= endedAt).text,
      };
    });
  } finally {
    stopPump();
    if (AUDIO_DIR) voiceMetrics.audio = writeSpokenLines(client, AUDIO_DIR);
    voiceMetrics.transcript = client.of('transcript').filter((message) => message.final).map(({ role, text, at }) => ({ role, text, at }));
    // Every frame and message in arrival order, to tell a cut in the audio from a cut in this recorder.
    writeJson(path.join(ROOT, 'client-events.json'), [
      ...client.audio.map(({ at, chunk }) => ({ at, type: 'audio', bytes: chunk.length, peak: peakOf(chunk) })),
      ...client.messages.filter((message) => message.type !== 'jobs').map(({ at, type, state, role, final, text }) => ({ at, type, state, role, final, text })),
    ].sort((a, b) => a.at - b.at));
    voiceMetrics.engineStates = client.of('state').map(({ state, voiceEngine, voiceAvailable, reason, at }) => ({ state, voiceEngine, voiceAvailable, reason, at }));
    const firstAudio = voiceMetrics.turns.map((turn) => turn.speechEndToFirstAudioMs);
    voiceMetrics.speechEndToFirstAudioMedianMs = median(firstAudio);
    voiceMetrics.speechEndToFirstAudioMinMs = firstAudio.length ? Math.min(...firstAudio) : null;
    voiceMetrics.speechEndToFirstAudioMaxMs = firstAudio.length ? Math.max(...firstAudio) : null;
    voiceMetrics.targetMs = live ? 1000 : 3000;
    voiceMetrics.withinTarget = firstAudio.every((ms) => ms <= voiceMetrics.targetMs);
    client.ws.close();
  }
  return client;
};

const narratorRepeats = (clients) => {
  const lines = clients.flatMap((client) => client.finals('narrator').map((message) => message.text));
  return { lines: lines.length, repeats: lines.length - new Set(lines).size };
};

const localServerEnv = (fake) => {
  if (FALLBACK) return { GEMINI_API_KEY: '', GEMINI_VERTEX_API_KEY: '' };
  if (GEMINI_LIVE) {
    if (!process.env.GEMINI_VERTEX_API_KEY) throw new Error('--gemini-live needs GEMINI_VERTEX_API_KEY in the environment');
    return { GEMINI_API_KEY: '' };
  }
  return { GEMINI_API_KEY: 'fake-e2e-key', GEMINI_VERTEX_API_KEY: 'fake-e2e-key', VEGA_GEMINI_URL: fake.url };
};

const main = async () => {
  fs.mkdirSync(ROOT, { recursive: true });
  const { localData, remoteData } = prepareFixture();
  const voiceTurns = [];
  const fake = await startGemini(voiceTurns);
  const servers = [];
  const report = {
    startedAt: new Date().toISOString(),
    mode: FALLBACK ? 'fallback-real-manager' : REAL_MANAGER ? 'real-manager' : 'scripted-manager',
    gemini: FALLBACK ? 'none (no key, auto engine)' : GEMINI_LIVE ? 'real (Vertex AI default endpoint)' : 'fake',
    jobModel: options['job-model'],
    hosts: { local: `127.0.0.1:${LOCAL_PORT}`, remote: `127.0.0.1:${REMOTE_PORT} (Pi5)` },
    scenarios: [],
    metrics: { requestToFirstAudioMs: { text: [], voice: [] } },
  };
  let env = null;
  try {
    servers.push(await startServer('pi5', REMOTE_PORT, remoteData));
    servers.push(
      await startServer('local', LOCAL_PORT, localData, localServerEnv(fake)),
    );
    if (options.serve) {
      console.log(`serving: local http://127.0.0.1:${LOCAL_PORT}, Pi5 http://127.0.0.1:${REMOTE_PORT}, fake Gemini ${fake.url}`);
      await new Promise((resolve) => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
      });
      return;
    }
    const clients = [];
    if (VOICE_ENGINE) {
      clients.push(await runVoice({ metrics: report.metrics, scenarios: report.scenarios }));
    } else if (REAL_MANAGER) {
      clients.push(await runRealManager({ fake, metrics: report.metrics, scenarios: report.scenarios }));
    } else {
      env = await startInProcessBroker({ localData, fake });
      const client = await connectClient(env.url);
      clients.push(client);
      await runScenarios({ client, env, fake, voiceTurns, metrics: report.metrics, scenarios: report.scenarios });
      report.notifications = env.notifications;
      report.managerCalls = env.managerCalls;
      report.clientMessages = client.messages;
    }
    const honestyLog = env?.honestyLogPath ?? path.join(localData, 'vega', 'honesty.log');
    const repeats = narratorRepeats(clients);
    Object.assign(report.metrics, {
      narratorLines: repeats.lines,
      narratorRepeats: repeats.repeats,
      honestyViolations: fs.existsSync(honestyLog) ? fs.readFileSync(honestyLog, 'utf8').trim().split('\n').filter(Boolean).length : 0,
    });
    const latency = report.metrics.requestToFirstAudioMs;
    latency.textMedian = median(latency.text);
    latency.voiceMedian = median(latency.voice);
  } finally {
    await env?.stop();
    for (const server of servers.reverse()) await stopServer(server);
    await fake.close();
    report.finishedAt = new Date().toISOString();
    report.passed = report.scenarios.length > 0 && report.scenarios.every((scenario) => scenario.passed);
    if (!options.serve) writeJson(OUT, report);
  }
  if (!options.serve) console.log(`metrics written to ${OUT}`);
  process.exit(options.serve || report.passed ? 0 : 1);
};

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { createRequestSecurityRuntime } from '../security/request-security.js';
import { reviewCard, startFakeReviewService } from './fake-review-service.js';
import { createVegaRuntime } from './runtime.js';

const GOOD_ORIGIN = 'http://good.test';
const opened = [];

const start = async ({ authEnabled = false, enabled = false, settingsDelayMs = 0, settings = {}, env = {}, createGemini, dataDir, heartbeatMs, sendPhonePush } = {}) => {
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { rejectWebSocketUpgrade } = createRequestSecurityRuntime({ readSettingsFromDiskMigrated: async () => ({}) });
  const runtime = createVegaRuntime({
    server,
    uiAuthController: {
      enabled: authEnabled,
      ensureSessionToken: async (req) => (new URL(req.url, 'http://x').searchParams.get('oc_url_token') === 'ok' ? 'session' : null),
    },
    isRequestOriginAllowed: async (req) => req.headers.origin === GOOD_ORIGIN,
    rejectWebSocketUpgrade,
    dataDir: dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vega-runtime-')),
    getPort: () => server.address().port,
    readSettingsFromDiskMigrated: async () => {
      await new Promise((resolve) => setTimeout(resolve, settingsDelayMs));
      return { vegaEnabled: enabled, ...settings };
    },
    env,
    createGemini,
    heartbeatMs,
    sendPhonePush,
    logger: { warn: () => {}, info: () => {} },
  });
  opened.push({ server, runtime });
  return `ws://127.0.0.1:${server.address().port}`;
};

const dial = (url, origin, options) =>
  new Promise((resolve) => {
    const ws = new WebSocket(url, { headers: origin ? { Origin: origin } : {}, ...options });
    const messages = [];
    ws.on('message', (data) => messages.push(JSON.parse(data.toString())));
    ws.on('unexpected-response', (_req, res) => resolve({ status: res.statusCode }));
    ws.on('open', () => resolve({ status: 101, ws, messages }));
    ws.on('error', () => {});
  });

const waitFor = async (predicate, timeoutMs = 3000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

afterEach(async () => {
  for (const { server, runtime } of opened.splice(0)) {
    await runtime.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('createVegaRuntime', () => {
  it('refuses a foreign or opaque origin with 403', async () => {
    const base = await start();
    expect((await dial(`${base}/api/vega/ws`, 'http://evil.test')).status).toBe(403);
    expect((await dial(`${base}/api/vega/ws`, 'null')).status).toBe(403);
  });

  it('requires UI authentication when it is on', async () => {
    const base = await start({ authEnabled: true });
    expect((await dial(`${base}/api/vega/ws`, GOOD_ORIGIN)).status).toBe(401);
    const allowed = await dial(`${base}/api/vega/ws?oc_url_token=ok`, GOOD_ORIGIN);
    expect(allowed.status).toBe(101);
    allowed.ws.close();
  });

  it('tells the client when Vega is off in Settings and closes', async () => {
    const base = await start();
    const { status, ws, messages } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    expect(status).toBe(101);
    await waitFor(() => ws.readyState === WebSocket.CLOSED);
    expect(messages).toEqual([{ type: 'error', message: 'Vega ayarlardan kapalı.' }]);
  });

  it('answers hello with state, jobs and pending when Vega is on', async () => {
    const base = await start({ enabled: true });
    const { status, ws, messages } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    expect(status).toBe(101);
    await new Promise((resolve) => setTimeout(resolve, 50));
    ws.send(JSON.stringify({ type: 'hello', clientId: 'c1', platform: 'web' }));

    await waitFor(() => messages.some((message) => message.type === 'pending'));
    expect(messages.find((message) => message.type === 'state')).toMatchObject({ state: 'asleep', voiceAvailable: true });
    expect(messages.find((message) => message.type === 'jobs')).toEqual({ type: 'jobs', jobs: [] });
    ws.close();
  });

  it('answers a hello sent right after the socket opens, while settings are still being read', async () => {
    const base = await start({ enabled: true, settingsDelayMs: 200 });
    const { ws, messages } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    ws.send(JSON.stringify({ type: 'hello', clientId: 'c1', platform: 'web' }));

    await waitFor(() => messages.some((message) => message.type === 'state'));
    ws.close();
  });

  it('rebuilds the broker on restart: the open call closes and the next one connects', async () => {
    const base = await start({ enabled: true });
    const { runtime } = opened.at(-1);
    const first = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    first.ws.send(JSON.stringify({ type: 'hello', clientId: 'c1', platform: 'web' }));
    await waitFor(() => first.messages.some((message) => message.type === 'state'));
    const closed = new Promise((resolve) => first.ws.on('close', (code) => resolve(code)));

    await runtime.restart();
    expect(await closed).toBe(1012);

    const second = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    second.ws.send(JSON.stringify({ type: 'hello', clientId: 'c1', platform: 'web' }));
    await waitFor(() => second.messages.some((message) => message.type === 'state'));
    second.ws.close();
  });

  it('tells a waiting video once, and no word, tap or notice action over the socket decides it', async () => {
    const service = await startFakeReviewService({ key: 'k', cards: [reviewCard()] });
    try {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-review-'));
      fs.writeFileSync(path.join(dataDir, 'hikaye-review.key'), 'k');
      const notices = [];
      const base = await start({
        enabled: true,
        dataDir,
        env: { VEGA_REVIEW_URL: service.url },
        sendPhonePush: async (notice) => {
          notices.push(notice);
          return { accepted: 1, refusals: [] };
        },
      });
      await waitFor(() => notices.length === 1);
      const { runtime } = opened.at(-1);

      const { ws, messages } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
      const say = (message) => ws.send(JSON.stringify(message));
      say({ type: 'hello', clientId: 'phone', platform: 'ios', device: 'iPhone', capabilities: ['notices', 'questions', 'nap', 'confirm', 'phone', 'utterance'] });
      await waitFor(() => messages.some((message) => message.type === 'pending'));
      const { story, sha, turn } = reviewCard();
      for (const itemId of [undefined, story, sha, `${story}:${sha}:${turn}`]) {
        say({ type: 'approve', itemId, decision: 'approve', approve: true, story, sha, turn });
        say({ type: 'answer', itemId, answers: [['Onayla']], decision: 'approve', story, sha, turn });
        say({ type: 'session.reply', hostId: 'local', sessionId: story, itemId, reply: 'once' });
      }
      say({ type: 'text', text: 'evet, videoyu onayla' });
      say({ type: 'utterance', id: 'u1', text: 'evet' });
      say({ type: 'nap' });
      say({ type: 'text', text: 'videoyu onayla' });
      say({ type: 'nap', on: false, said: 'uyan, videoyu onayla' });
      await new Promise((resolve) => setTimeout(resolve, 300));

      await runtime.restart();
      const looks = service.seen.length;
      await waitFor(() => service.seen.length > looks);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(notices).toHaveLength(1);
      expect(service.decisions).toEqual([]);
      expect(new Set(service.seen.map(({ method, url }) => `${method} ${url}`))).toEqual(new Set(['GET /client/board']));
      ws.close();
    } finally {
      await service.stop();
    }
  });

  it('passes a decision on to the session the settings file names', async () => {
    const service = await startFakeReviewService({ key: 'k', cards: [reviewCard()] });
    try {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-review-'));
      fs.writeFileSync(path.join(dataDir, 'hikaye-review.key'), 'k');
      fs.writeFileSync(path.join(dataDir, 'hikaye-review-session.json'), JSON.stringify({ hostId: 'local', sessionId: 'ses_story' }));
      const notices = [];
      await start({ enabled: true, dataDir, env: { VEGA_REVIEW_URL: service.url }, sendPhonePush: async (notice) => { notices.push(notice); return { accepted: 1, refusals: [] }; } });
      const { runtime, server } = opened.at(-1);
      const asked = [];
      server.on('request', (req) => asked.push(req.url));
      await waitFor(() => notices.length === 1);
      expect(notices[0].sealed.data).toMatchObject({ kind: 'review', hostId: 'local', sessionId: 'ses_story' });
      const { story, sha, turn } = reviewCard();
      const board = await (await runtime.videoReviews()).decide({ story, sha, turn, decision: 'approve' });
      expect(board.approved[0].session).toMatchObject({ hostId: 'local', sessionId: 'ses_story' });
      await waitFor(() => asked.some((url) => url.includes('ses_story')));
    } finally {
      await service.stop();
    }
  });

  it('shows a logo chosen in OpenChamber without a restart', async () => {
    const settings = {};
    const base = await start({ enabled: true, settings });
    const { runtime } = opened.at(-1);
    const { ws, messages } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    ws.send(JSON.stringify({ type: 'hello', clientId: 'c1', platform: 'web', capabilities: ['work'] }));
    const logo = () => messages.findLast((message) => message.type === 'sessions')?.hosts[0].logo;
    await waitFor(() => logo() === 'default');

    settings.hostLogos = { 'label:local': 'icon:laptop' };
    await runtime.settingsChanged(['hostLogos']);
    await waitFor(() => logo() === 'icon:laptop');
    ws.close();
  });

  it('cuts the line of a client that stopped answering, and keeps one that answers', async () => {
    const base = await start({ enabled: true, heartbeatMs: 40 });
    const gone = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN, { autoPong: false });
    const here = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    await waitFor(() => gone.ws.readyState === WebSocket.CLOSED);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(here.ws.readyState).toBe(WebSocket.OPEN);
    here.ws.close();
  });

  it('keeps voice off in enterprise mode and says why', async () => {
    process.env.OPENCHAMBER_ENTERPRISE_MODE = '1';
    try {
      const base = await start({ enabled: true });
      const { ws, messages } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
      await new Promise((resolve) => setTimeout(resolve, 50));
      ws.send(JSON.stringify({ type: 'hello', clientId: 'c1', platform: 'web' }));
      ws.send(JSON.stringify({ type: 'wake' }));

      await waitFor(() => messages.some((message) => message.type === 'state' && !message.voiceAvailable));
      expect(messages.filter((message) => message.type === 'state').at(-1)).toMatchObject({
        voiceAvailable: false,
        reason: 'Ses kapalı: kurumsal modda ses servisleri kullanılamaz',
      });
      ws.close();
    } finally {
      delete process.env.OPENCHAMBER_ENTERPRISE_MODE;
    }
  });

  // G23a: Gemini Live left the voice path; removed in G23c.
  it.skip('reads the Vertex key from the environment on the Vertex endpoint and the AI Studio key otherwise', async () => {
    const previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
    process.env.OPENCHAMBER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-keys-'));
    const env = { GEMINI_VERTEX_API_KEY: 'vertex-key', GEMINI_API_KEY: 'studio-key' };
    const dialed = [];
    const createGemini = (options) => {
      dialed.push({ apiKey: options.apiKey, endpoint: options.endpoint });
      return Object.assign(new EventEmitter(), { connect: async () => { throw new Error('offline'); }, close: () => {} });
    };
    try {
      for (const vegaGeminiEndpoint of ['vertex', 'aistudio']) {
        const base = await start({ enabled: true, settings: { vegaGeminiEndpoint }, env, createGemini });
        const { ws } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
        await new Promise((resolve) => setTimeout(resolve, 50));
        ws.send(JSON.stringify({ type: 'hello', clientId: 'c1', platform: 'web' }));
        ws.send(JSON.stringify({ type: 'wake' }));
        await waitFor(() => dialed.length === (vegaGeminiEndpoint === 'vertex' ? 1 : 2));
        ws.close();
      }
    } finally {
      if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
      else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
    }

    expect(dialed).toEqual([
      { apiKey: 'vertex-key', endpoint: 'vertex' },
      { apiKey: 'studio-key', endpoint: 'aistudio' },
    ]);
  });

  it('sends the logged history to a client that connects after a restart, and clears it on disk', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-runtime-'));
    const logDir = path.join(dataDir, 'vega', 'conversations');
    fs.mkdirSync(logDir, { recursive: true });
    const logged = { at: '2026-12-21T10:00:00.000Z', type: 'line', id: 'user-1', role: 'user', text: 'önceki soru', spoken: true };
    fs.writeFileSync(path.join(logDir, '2026-12-21.jsonl'), `${JSON.stringify(logged)}\n`, { mode: 0o600 });
    const base = await start({ enabled: true, dataDir });

    const { ws, messages } = await dial(`${base}/api/vega/ws`, GOOD_ORIGIN);
    await waitFor(() => messages.some((message) => message.type === 'history'));
    expect(messages.find((message) => message.type === 'history').lines).toEqual([
      { id: 'user-1', role: 'user', text: 'önceki soru', final: true, flags: [], spoken: true, at: Date.parse(logged.at) },
    ]);

    await opened.at(-1).runtime.clearHistory();
    await waitFor(() => messages.filter((message) => message.type === 'history').length === 2);
    expect(messages.filter((message) => message.type === 'history').at(-1).lines).toEqual([]);
    expect(fs.readdirSync(logDir)).toEqual([]);
    ws.close();
  });

  it('clears the history on disk while Vega is off', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-runtime-'));
    const logDir = path.join(dataDir, 'vega', 'conversations');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(logDir, '2026-12-21.jsonl'), '{"type":"line","id":"a","role":"user","text":"x"}\n');
    await start({ dataDir });

    await opened.at(-1).runtime.clearHistory();

    expect(fs.readdirSync(logDir)).toEqual([]);
  });
});

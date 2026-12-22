import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createUiAuth } from '../ui-auth/ui-auth.js';
import { internalAuthHeaders } from '../ui-auth/internal-credential.js';
import { readVoiceKey } from '../tts/voice-keys.js';
import { registerVegaConfigRoutes } from './config-routes.js';

const FAKE_KEY = 'AIzaFAKE-route-key-000000000000000000abcd';
const FAKE_TOKEN = 'fake-route-token-000000000000-5678';

let dataDir;
let previousDataDir;
const servers = [];

beforeEach(() => {
  previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-config-routes-'));
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
});

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
  else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

// Google is never reached from a test: by default every key is accepted.
const acceptingGemini = () => ({ connect: async () => {}, close: () => {} });

const createApp = async ({ scope = 'local', password = crypto.randomBytes(16).toString('hex'), restarts = [], createGemini = acceptingGemini, fetchImpl } = {}) => {
  const auth = createUiAuth({ password });
  const app = express();
  app.use(express.json());
  app.post('/auth/session', auth.handleSessionCreate);
  app.use('/api', (req, res, next) => auth.requireAuth(req, res, next));
  registerVegaConfigRoutes(app, {
    express,
    dataDir,
    readSettingsFromDiskMigrated: async () => ({ vegaGeminiEndpoint: 'vertex' }),
    tunnelAuthController: { classifyRequestScope: () => scope },
    getVegaRuntime: () => ({ restart: async () => restarts.push(Date.now()) }),
    env: {},
    createGemini,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { app: server, password };
};

const signedIn = async (options) => {
  const { app, password } = await createApp(options);
  const agent = request.agent(app);
  await agent.post('/auth/session').send({ password }).expect(200);
  return agent;
};

const SAVE = { geminiKey: FAKE_KEY, hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', token: FAKE_TOKEN }] };

describe('Vega config routes', () => {
  it('lets a signed-in owner save and answers only set and last four', async () => {
    const agent = await signedIn();
    const saved = await agent.put('/api/vega/config').send(SAVE).expect(200);
    expect(saved.body).toMatchObject({ geminiKey: { set: true, last4: 'abcd' }, hosts: [{ id: 'pi5', token: { set: true, last4: '5678' } }], needsReconnect: true });

    const read = await agent.get('/api/vega/config').expect(200);
    for (const body of [saved.text, read.text]) {
      expect(body).not.toContain(FAKE_KEY);
      expect(body).not.toContain(FAKE_TOKEN);
    }
  });

  it('refuses anyone not signed in', async () => {
    const { app } = await createApp();
    await request(app).put('/api/vega/config').send(SAVE).expect(401);
    await request(app).get('/api/vega/config').expect(401);
    await request(app).post('/api/vega/config/test').send({ target: 'gemini' }).expect(401);
    expect(readVoiceKey('gemini')).toBeUndefined();
  });

  it("refuses Vega's own loopback credential, so nothing said by voice reaches the secrets", async () => {
    const { app } = await createApp();
    await request(app).put('/api/vega/config').set(internalAuthHeaders()).send(SAVE).expect(403);
    await request(app).post('/api/vega/config/test').set(internalAuthHeaders()).send({ target: 'gemini' }).expect(403);
    await request(app).post('/api/vega/reconnect').set(internalAuthHeaders()).expect(403);
    await request(app).post('/api/vega/config/voice-preview').set(internalAuthHeaders()).send({ voice: 'Aoede' }).expect(403);
    expect(readVoiceKey('gemini')).toBeUndefined();
    expect(fs.existsSync(path.join(dataDir, 'vega-hosts.json'))).toBe(false);
  });

  it('refuses a visitor through a shared tunnel link', async () => {
    const agent = await signedIn({ scope: 'tunnel' });
    await agent.put('/api/vega/config').send(SAVE).expect(403);
    expect(readVoiceKey('gemini')).toBeUndefined();
  });

  it('shows the host list only to the owner, not through a tunnel link or to Vega itself', async () => {
    const owner = await signedIn();
    await owner.put('/api/vega/config').send({ hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', readRoots: ['/home/pi/notes'] }] }).expect(200);
    expect((await owner.get('/api/vega/config').expect(200)).body.hosts).toHaveLength(1);

    const tunnel = await signedIn({ scope: 'tunnel' });
    const { app } = await createApp();
    for (const response of [await tunnel.get('/api/vega/config').expect(200), await request(app).get('/api/vega/config').set(internalAuthHeaders()).expect(200)]) {
      expect(response.body.hosts).toEqual([]);
      expect(response.text).not.toContain('pi5.test');
      expect(response.text).not.toContain('/home/pi/notes');
    }
  });

  it('rejects a malformed body without echoing it', async () => {
    const agent = await signedIn();
    const response = await agent.put('/api/vega/config').send({ geminiKey: FAKE_KEY, extra: FAKE_TOKEN }).expect(400);
    expect(response.text).not.toContain(FAKE_TOKEN);
    expect(response.text).not.toContain(FAKE_KEY);
  });

  it('keeps the key on an empty value, removes it only on an explicit clear, and logs each change without the key', async () => {
    const logged = [];
    const original = console.log;
    console.log = (...args) => logged.push(args.map(String).join(' '));
    try {
      const agent = await signedIn();
      await agent.put('/api/vega/config').send({ geminiKey: FAKE_KEY }).expect(200);
      for (const empty of [null, '']) await agent.put('/api/vega/config').send({ geminiKey: empty }).expect(400);
      expect(readVoiceKey('gemini')).toBe(FAKE_KEY);
      const cleared = await agent.put('/api/vega/config').send({ clear: ['geminiKey'] }).expect(200);
      expect(cleared.body.geminiKey.set).toBe(false);
      expect(cleared.body.keyChanges).toBeUndefined();
      expect(readVoiceKey('gemini')).toBeUndefined();
    } finally {
      console.log = original;
    }
    const lines = logged.filter((line) => line.startsWith('[keys]'));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\[keys\] \d{4}-\d\d-\d\dT\S+Z set gemini client=owner scope=local ip=\S+$/);
    expect(lines[1]).toMatch(/^\[keys\] \S+ clear gemini client=owner scope=local ip=\S+$/);
    const text = logged.join('\n');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain(FAKE_KEY.slice(-4));
  });

  it('tries a new key before saving it and refuses to save one Google rejects', async () => {
    const tried = [];
    const logged = [];
    const original = console.log;
    console.log = (...args) => logged.push(args.map(String).join(' '));
    try {
      const agent = await signedIn({
        createGemini: ({ apiKey }) => ({
          connect: async () => {
            tried.push(apiKey);
            throw new Error(`Gemini closed (1007) API key not valid. Please pass a valid API key. ${apiKey}`);
          },
          close: () => {},
        }),
      });
      const response = await agent.put('/api/vega/config').send({ geminiKey: FAKE_KEY }).expect(400);
      expect(response.body.keyRejected).toBe(true);
      expect(response.text).not.toContain(FAKE_KEY);
      expect(tried).toEqual([FAKE_KEY]);
      expect(readVoiceKey('gemini')).toBeUndefined();
    } finally {
      console.log = original;
    }
    expect(logged.filter((line) => line.startsWith('[keys]'))).toEqual([]);
  });

  it('logs host token changes by host id, without the token', async () => {
    const logged = [];
    const original = console.log;
    console.log = (...args) => logged.push(args.map(String).join(' '));
    try {
      const agent = await signedIn();
      await agent.put('/api/vega/config').send({ hosts: SAVE.hosts }).expect(200);
      await agent.put('/api/vega/config').send({ hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', token: '' }] }).expect(400);
      await agent.put('/api/vega/config').send({ hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', clearToken: true }] }).expect(200);
    } finally {
      console.log = original;
    }
    const lines = logged.filter((line) => line.startsWith('[keys]'));
    expect(lines.map((line) => line.split(' ').slice(2, 4).join(' '))).toEqual(['set host-token:pi5', 'clear host-token:pi5']);
    expect(logged.join('\n')).not.toContain(FAKE_TOKEN);
    expect(logged.join('\n')).not.toContain(FAKE_TOKEN.slice(-4));
  });

  it('still saves a new key when trying it fails for another reason than the key', async () => {
    const agent = await signedIn({ createGemini: () => ({ connect: async () => { throw new Error('connection timed out'); }, close: () => {} }) });
    await agent.put('/api/vega/config').send({ geminiKey: FAKE_KEY }).expect(200);
    expect(readVoiceKey('gemini')).toBe(FAKE_KEY);
  });

  it('reconnects Vega on request so saved hosts and the memory folder apply', async () => {
    const restarts = [];
    const agent = await signedIn({ restarts });
    await agent.post('/api/vega/reconnect').expect(200);
    expect(restarts).toHaveLength(1);
  });

  it('keeps the key and the token out of the server log, even when the test fails', async () => {
    const logged = [];
    const originals = {};
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      originals[level] = console[level];
      console[level] = (...args) => logged.push(args.map(String).join(' '));
    }
    try {
      const agent = await signedIn({
        createGemini: ({ apiKey }) => ({ connect: async () => { throw new Error(`rejected ${apiKey}`); }, close: () => {} }),
        fetchImpl: async (_url, { headers }) => { throw new Error(`refused ${headers.Authorization}`); },
      });
      await agent.put('/api/vega/config').send(SAVE).expect(200);
      const gemini = await agent.post('/api/vega/config/test').send({ target: 'gemini' }).expect(200);
      const host = await agent.post('/api/vega/config/test').send({ target: 'host', hostId: 'pi5' }).expect(200);
      expect(gemini.body.ok).toBe(false);
      expect(host.body.ok).toBe(false);
      for (const body of [gemini.text, host.text]) {
        expect(body).not.toContain(FAKE_KEY);
        expect(body).not.toContain(FAKE_TOKEN);
      }
      await agent.put('/api/vega/config').send({ ...SAVE, extra: true }).expect(400);
    } finally {
      Object.assign(console, originals);
    }
    const text = logged.join('\n');
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain(FAKE_TOKEN);
  });

  it('tests the connection and says plainly when there is no key', async () => {
    const agent = await signedIn();
    const response = await agent.post('/api/vega/config/test').send({ target: 'gemini' }).expect(200);
    expect(response.body).toEqual({ ok: false, error: 'no Gemini key' });
  });
});

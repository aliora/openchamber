import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readVoiceKey } from '../tts/voice-keys.js';
import { describeSecret, describeVegaConfig, previewVoice, resolveGeminiKey, testGemini, testHost, updateVegaConfig } from './config.js';
import { startFakeGeminiServer } from './fake-gemini-server.js';
import { createGeminiLiveSession } from './gemini-live.js';
import { readVegaSettings } from './settings.js';

const FAKE_KEY = 'AIzaFAKE-test-key-0000000000000000000wxyz';
const FAKE_TOKEN = 'fake-host-token-for-tests-9876';

let dataDir;
let previousDataDir;
const closers = [];

beforeEach(() => {
  previousDataDir = process.env.OPENCHAMBER_DATA_DIR;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-config-'));
  process.env.OPENCHAMBER_DATA_DIR = dataDir;
});

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  if (previousDataDir === undefined) delete process.env.OPENCHAMBER_DATA_DIR;
  else process.env.OPENCHAMBER_DATA_DIR = previousDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const hostsFile = () => path.join(dataDir, 'vega-hosts.json');

describe('Vega config secrets', () => {
  it('tells only whether a secret is set and, for a long one, its last four characters', () => {
    expect(describeSecret(FAKE_KEY)).toEqual({ set: true, last4: 'wxyz' });
    expect(describeSecret('short')).toEqual({ set: true, last4: null });
    expect(describeSecret(undefined)).toEqual({ set: false, last4: null });
  });

  it('stores the key and the host tokens owner-only and never answers them whole', async () => {
    await updateVegaConfig({
      dataDir,
      body: { geminiKey: FAKE_KEY, hosts: [{ id: 'pi5', label: 'Pi 5', url: 'http://pi5.test:3000/', token: FAKE_TOKEN, readRoots: ['/home/pi'] }] },
    });

    expect(readVoiceKey('gemini')).toBe(FAKE_KEY);
    if (process.platform !== 'win32') {
      expect(fs.statSync(hostsFile()).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.join(dataDir, 'voice-keys.json')).mode & 0o777).toBe(0o600);
    }
    const described = await describeVegaConfig({ dataDir, endpoint: 'vertex', env: {} });
    const text = JSON.stringify(described);
    expect(text).not.toContain(FAKE_KEY);
    expect(text).not.toContain(FAKE_TOKEN);
    expect(described.geminiKey).toEqual({ set: true, last4: 'wxyz', source: 'stored', envName: null });
    expect(described.hosts).toEqual([
      { id: 'pi5', label: 'Pi 5', url: 'http://pi5.test:3000', readRoots: ['/home/pi'], token: { set: true, last4: '9876' } },
    ]);
  });

  it('names the environment key Vega falls back to without showing it', async () => {
    const env = { GEMINI_VERTEX_API_KEY: FAKE_KEY };
    const described = await describeVegaConfig({ dataDir, endpoint: 'vertex', env });
    expect(described.geminiKey).toMatchObject({ set: true, source: 'env', envName: 'GEMINI_VERTEX_API_KEY' });
    expect(JSON.stringify(described)).not.toContain(FAKE_KEY);
    expect(resolveGeminiKey('aistudio', env)).toEqual({ key: undefined, source: null, envName: 'GEMINI_API_KEY' });
  });

  it('keeps a host token when the form leaves it blank and drops it when the url moves', async () => {
    await updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', token: FAKE_TOKEN }] } });
    await updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', label: 'Pi', url: 'http://pi5.test:3000' }] } });
    expect(JSON.parse(fs.readFileSync(hostsFile(), 'utf8'))[0].token).toBe(FAKE_TOKEN);

    await updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url: 'http://elsewhere.test:3000' }] } });
    expect(JSON.parse(fs.readFileSync(hostsFile(), 'utf8'))[0].token).toBeUndefined();
  });

  it('refuses an empty key instead of removing the stored one, and removes it only on an explicit clear', async () => {
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });
    for (const empty of [null, '', '  ']) await expect(updateVegaConfig({ dataDir, body: { geminiKey: empty } })).rejects.toThrow();
    await expect(updateVegaConfig({ dataDir, body: { geminiKey: '', hosts: [{ id: 'a', url: 'http://a.test' }] } })).rejects.toThrow();
    expect(fs.existsSync(hostsFile())).toBe(false);
    await expect(updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY, clear: ['geminiKey'] } })).rejects.toThrow();
    expect(readVoiceKey('gemini')).toBe(FAKE_KEY);
    expect(await updateVegaConfig({ dataDir, body: { clear: ['geminiKey'] } })).toEqual({ needsReconnect: false, keyChanges: [{ kind: 'gemini', action: 'clear' }] });
    expect(readVoiceKey('gemini')).toBeUndefined();
  });

  it('refuses a malformed patch before writing', async () => {
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });
    await expect(updateVegaConfig({ dataDir, body: { hosts: [{ id: 'local', url: 'http://x.test' }] } })).rejects.toThrow();
    await expect(updateVegaConfig({ dataDir, body: { hosts: [{ id: 'a', url: 'file:///etc' }] } })).rejects.toThrow();
    await expect(updateVegaConfig({ dataDir, body: { vegaGeminiUrl: 'ws://evil.test' } })).rejects.toThrow();
    expect(fs.existsSync(hostsFile())).toBe(false);
    expect(readVoiceKey('gemini')).toBe(FAKE_KEY);
  });

  it('keeps a host token on an empty value, removes it only on clearToken, and reports token changes without the token', async () => {
    const saved = await updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', token: FAKE_TOKEN }] } });
    expect(saved.keyChanges).toEqual([{ kind: 'host-token:pi5', action: 'set' }]);
    for (const empty of [null, '', '  ']) {
      await expect(updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', token: empty }] } })).rejects.toThrow();
    }
    await expect(updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', token: 'x', clearToken: true }] } })).rejects.toThrow();
    expect(JSON.parse(fs.readFileSync(hostsFile(), 'utf8'))[0].token).toBe(FAKE_TOKEN);
    const kept = await updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url: 'http://pi5.test:3000' }] } });
    expect(kept.keyChanges).toEqual([]);
    const cleared = await updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url: 'http://pi5.test:3000', clearToken: true }] } });
    expect(cleared.keyChanges).toEqual([{ kind: 'host-token:pi5', action: 'clear' }]);
    expect(JSON.parse(fs.readFileSync(hostsFile(), 'utf8'))[0].token).toBeUndefined();
    expect(JSON.stringify([saved, kept, cleared])).not.toContain(FAKE_TOKEN);
  });

  it('reports a broken hosts file without quoting the token in it', async () => {
    fs.writeFileSync(hostsFile(), `[{"id":"pi5","url":"http://pi5.test","token": ${FAKE_TOKEN}}]`);
    const described = await describeVegaConfig({ dataDir, endpoint: 'vertex', env: {} });
    expect(described.hostsError).toBe('vega-hosts.json is not valid JSON');
    expect(JSON.stringify(described)).not.toContain('fake-host');
  });

  it('refuses to save hosts over a file it cannot read, so the tokens in it survive', async () => {
    const broken = `[{"id":"pi5","url":"http://pi5.test","token": ${FAKE_TOKEN}}]`;
    fs.writeFileSync(hostsFile(), broken);
    await expect(updateVegaConfig({ dataDir, body: { hosts: [{ id: 'msi', url: 'http://msi.test' }] } })).rejects.toThrow('unreadable');
    expect(fs.readFileSync(hostsFile(), 'utf8')).toBe(broken);
  });

  it('writes nothing into settings.json, so read_settings and other machines never see it', async () => {
    fs.writeFileSync(path.join(dataDir, 'settings.json'), '{"themeId":"dark"}');
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY, hosts: [{ id: 'msi', url: 'http://msi.test', token: FAKE_TOKEN }] } });
    expect(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).toBe('{"themeId":"dark"}');
  });
});

describe('Vega connection test', () => {
  const settings = readVegaSettings({ vegaGeminiEndpoint: 'vertex', vegaVertexProject: '123456789012' });

  it('passes when Gemini Live accepts the setup with the stored key', async () => {
    const fake = await startFakeGeminiServer({ script: { vertex: { models: ['gemini-3.8-live'] } } });
    closers.push(() => fake.close());
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });

    expect(await testGemini({ settings, env: {}, createGemini: createGeminiLiveSession, geminiUrl: fake.url })).toEqual({ ok: true });
    expect(fake.requestUrls[0]).toContain(encodeURIComponent(FAKE_KEY));
    expect(fake.received.length).toBeGreaterThan(0);
    expect(JSON.stringify(fake.received)).not.toContain(FAKE_KEY);
  });

  it('answers a rejection with the key masked', async () => {
    const fake = await startFakeGeminiServer({ script: { failSetup: { code: 1008, reason: `API key ${FAKE_KEY} not valid` } } });
    closers.push(() => fake.close());
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });

    const result = await testGemini({ settings, env: {}, createGemini: createGeminiLiveSession, geminiUrl: fake.url });
    expect(result.ok).toBe(false);
    expect(result.error).toContain('not valid');
    expect(result.error).not.toContain(FAKE_KEY);
  });

  it('masks the key even when the Live client does not', async () => {
    await updateVegaConfig({ dataDir, body: { geminiKey: 'plain-secret-without-format' } });
    const createGemini = () => ({ connect: async () => { throw new Error('refused plain-secret-without-format'); }, close: () => {} });
    const result = await testGemini({ settings, env: {}, createGemini });
    expect(result).toEqual({ ok: false, error: 'refused ***' });
  });

  it('says there is no Vertex project instead of dialing without one', async () => {
    const fake = await startFakeGeminiServer({ script: { vertex: {} } });
    closers.push(() => fake.close());
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });

    const unset = readVegaSettings({ vegaGeminiEndpoint: 'vertex' });
    expect(await testGemini({ settings: unset, env: {}, createGemini: createGeminiLiveSession, geminiUrl: fake.url })).toEqual({ ok: false, error: 'no Vertex project is set' });
    expect(fake.requestUrls).toHaveLength(0);
  });

  it('says there is no key without dialing', async () => {
    let dialed = false;
    const createGemini = () => { dialed = true; };
    expect(await testGemini({ settings, env: {}, createGemini })).toEqual({ ok: false, error: 'no Gemini key' });
    expect(dialed).toBe(false);
  });

  it('checks a remote host with its token and masks the token in a failure', async () => {
    let seen = null;
    const server = http.createServer((req, res) => {
      seen = req.headers.authorization;
      res.writeHead(req.headers.authorization === `Bearer ${FAKE_TOKEN}` ? 200 : 401).end('{}');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise((resolve) => server.close(resolve)));
    const url = `http://127.0.0.1:${server.address().port}`;
    await updateVegaConfig({ dataDir, body: { hosts: [{ id: 'pi5', url, token: FAKE_TOKEN }, { id: 'msi', url, token: 'wrong-token-value-000000' }] } });

    expect(await testHost({ dataDir, hostId: 'pi5' })).toEqual({ ok: true });
    expect(seen).toBe(`Bearer ${FAKE_TOKEN}`);
    expect(await testHost({ dataDir, hostId: 'msi' })).toEqual({ ok: false, error: 'host refused the token' });

    const fetchImpl = async () => { throw new Error(`connect failed with ${FAKE_TOKEN}`); };
    const failed = await testHost({ dataDir, hostId: 'pi5', fetchImpl });
    expect(failed.error).not.toContain(FAKE_TOKEN);
  });
});

describe('Vega voice preview', () => {
  const settings = readVegaSettings({ vegaGeminiEndpoint: 'vertex', vegaVertexProject: '123456789012' });

  it('answers the line spoken in the chosen voice as a WAV file, without the key in what Gemini receives', async () => {
    const fake = await startFakeGeminiServer({ script: { vertex: { models: ['gemini-3.8-live'] } } });
    closers.push(() => fake.close());
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });

    const result = await previewVoice({ settings, voice: 'Aoede', env: {}, createGemini: createGeminiLiveSession, geminiUrl: fake.url });
    expect(result.ok).toBe(true);
    expect(result.wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(result.wav.readUInt32LE(24)).toBe(24000);
    expect(result.wav.length).toBeGreaterThan(44);
    const setup = fake.received.find((message) => message.setup).setup;
    expect(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Aoede');
    expect(JSON.stringify(fake.received)).not.toContain(FAKE_KEY);
  });

  it('refuses a voice name that is not a Live voice before dialing, and masks a failure', async () => {
    let dialed = false;
    const createGemini = () => { dialed = true; };
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });
    expect(await previewVoice({ settings, voice: 'en-us-enya"; x', env: {}, createGemini })).toEqual({ ok: false, error: 'unknown voice' });
    expect(dialed).toBe(false);

    const failing = () => ({ connect: async () => { throw new Error(`denied ${FAKE_KEY}`); }, close: () => {}, on: () => {} });
    const result = await previewVoice({ settings, voice: 'Aoede', env: {}, createGemini: failing });
    expect(result).toEqual({ ok: false, error: 'denied ***' });
  });

  it('leaves no timer behind when the line cannot be sent', async () => {
    await updateVegaConfig({ dataDir, body: { geminiKey: FAKE_KEY } });
    const broken = () => ({ connect: async () => {}, close: () => {}, on: () => {}, sendText: () => { throw new Error(`send failed ${FAKE_KEY}`); } });
    vi.useFakeTimers();
    try {
      expect(await previewVoice({ settings, voice: 'Aoede', env: {}, createGemini: broken })).toEqual({ ok: false, error: 'send failed ***' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

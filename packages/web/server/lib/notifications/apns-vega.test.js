import crypto from 'node:crypto';
import http2 from 'node:http2';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentPhoneNotice } from '../vega/phone-notices.js';
import { createApnsRuntime } from './apns-runtime.js';
import { openPushContent } from './push-seal.js';

const P8 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const CONFIG = { keyId: 'KEY123', teamId: 'TEAM123', p8: P8, bundleId: 'com.agft.openchamber' };
const PUSH_KEY = crypto.randomBytes(32).toString('base64');
const NOTICE = {
  title: 'Vega',
  body: 'Yeni bir bildirim var.',
  level: 'time-sensitive',
  tag: 'tag-1',
  threadId: 'thread-1',
  sealed: { title: 'MSI · Rapor', body: 'npm publish çalıştırmak istiyor.', data: { host: 'msi', session: 'ses_1' } },
};

const memoryFs = () => {
  const files = new Map();
  return {
    mkdir: vi.fn(async () => {}),
    readFile: vi.fn(async (file) => {
      if (!files.has(file)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files.get(file);
    }),
    writeFile: vi.fn(async (file, text) => void files.set(file, text)),
    rename: vi.fn(async (from, to) => { files.set(to, files.get(from)); files.delete(from); }),
    chmod: vi.fn(async () => {}),
    unlink: vi.fn(async (file) => void files.delete(file)),
  };
};

/** Apple's push service: answers over real HTTP/2 and keeps what it was sent. */
const startFakeApple = async () => {
  const received = [];
  /** The refused tokens, each with the moment Apple names or none. */
  const gone = new Map();
  const malformed = new Set();
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.on('data', (chunk) => { body += chunk; });
    stream.on('end', () => {
      const token = headers[':path'].split('/').pop();
      received.push({ token, headers, body, payload: JSON.parse(body) });
      const [status, reason] = gone.has(token) ? [410, 'Unregistered'] : malformed.has(token) ? [400, 'BadDeviceToken'] : [200];
      stream.respond({ ':status': status });
      stream.end(reason && JSON.stringify({ reason, timestamp: gone.get(token) }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { received, gone, malformed, connect: () => http2.connect(`http://127.0.0.1:${port}`), close: () => server.close() };
};

const createRuntime = (apple, { config = CONFIG } = {}) => createApnsRuntime({
  fsPromises: memoryFs(),
  path,
  crypto,
  http2: { connect: apple.connect },
  APNS_TOKENS_FILE_PATH: '/data/apns-tokens.json',
  readSettingsFromDiskMigrated: async () => (config ? { apnsConfig: config } : {}),
  relayKeyStore: { generation: () => 0 },
});

describe('sendApnsToVegaApps', () => {
  let apple;
  beforeEach(async () => {
    apple = await startFakeApple();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('the relay must not be used'); }));
  });
  afterEach(() => {
    apple.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const register = (runtime, token, { pushKey, app = 'vega', session = 's1' } = {}) =>
    runtime.addOrUpdateApnsToken(session, token, undefined, 'ios', 'sandbox', pushKey, undefined, app);

  it('reaches the Vega app under its own bundle, with the text sealed for the phone', async () => {
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { pushKey: PUSH_KEY });

    await runtime.sendApnsToVegaApps(NOTICE);

    expect(apple.received).toHaveLength(1);
    const [{ headers, body, payload }] = apple.received;
    expect(headers['apns-topic']).toBe('com.agft.openchamber');
    expect(headers['apns-collapse-id']).toBe('tag-1');
    expect(payload.aps).toMatchObject({
      alert: { title: 'Vega', body: 'Yeni bir bildirim var.' },
      'interruption-level': 'time-sensitive',
      'thread-id': 'thread-1',
      'mutable-content': 1,
      sound: 'default',
    });
    expect(body).not.toMatch(/Rapor|publish|ses_1/);
    expect(openPushContent(PUSH_KEY, payload.enc)).toEqual(NOTICE.sealed);
  });

  it('sends a phone without a key only the text Apple may read', async () => {
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { pushKey: 'not-a-key' });

    await runtime.sendApnsToVegaApps(NOTICE);

    expect(apple.received[0].payload.enc).toBeUndefined();
    expect(apple.received[0].body).not.toMatch(/Rapor|publish|ses_1/);
  });

  it('makes a passive notice silent', async () => {
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { pushKey: PUSH_KEY });

    await runtime.sendApnsToVegaApps({ ...NOTICE, level: 'passive' });

    expect(apple.received[0].payload.aps.sound).toBeUndefined();
  });

  it('keeps the notices of the two apps apart', async () => {
    const runtime = createRuntime(apple);
    await register(runtime, 'vega-phone', { pushKey: PUSH_KEY });
    await register(runtime, 'old-phone', { app: null });

    await runtime.sendApnsToVegaApps(NOTICE);
    await runtime.sendApnsToAllUiSessions({ title: 'Ready', body: 'Task', tag: 'old' });

    expect(apple.received.map(({ token, headers }) => [token, headers['apns-topic']])).toEqual([
      ['vega-phone', 'com.agft.openchamber'],
      ['old-phone', 'com.agft.openchamber'],
    ]);
  });

  it('counts a phone only for the app that registered its token last', async () => {
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { app: null });
    await register(runtime, 'phone', { pushKey: PUSH_KEY, session: 's2' });

    await runtime.sendApnsToAllUiSessions({ title: 'Ready', body: 'Task', tag: 'old' });
    expect(apple.received).toHaveLength(0);
    await runtime.sendApnsToVegaApps(NOTICE);
    expect(apple.received).toHaveLength(1);

    await register(runtime, 'phone', { app: null, session: 's3' });
    await runtime.sendApnsToVegaApps(NOTICE);
    expect(apple.received).toHaveLength(1);
  });

  it('sends once to a phone registered under two sessions', async () => {
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { pushKey: PUSH_KEY });
    await register(runtime, 'phone', { pushKey: PUSH_KEY, session: 's2' });

    await runtime.sendApnsToVegaApps(NOTICE);

    expect(apple.received).toHaveLength(1);
  });

  it.each([['410 Unregistered', 'gone'], ['400 BadDeviceToken', 'malformed']])('says that Apple answered %s, never for which phone', async (refusal, refused) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtime = createRuntime(apple);
    await register(runtime, 'phone-address', { pushKey: PUSH_KEY });
    if (refused === 'gone') apple.gone.set('phone-address');
    else apple.malformed.add('phone-address');

    expect(await runtime.sendApnsToVegaApps(NOTICE)).toEqual({ accepted: 0, refusals: [refusal] });

    const [status, reason] = refusal.split(' ');
    expect(warn.mock.calls).toEqual([[`[APNs] push refused status=${status} reason=${reason} environment=sandbox; phone forgotten`]]);
  });

  it('forgets a phone Apple no longer knows', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { pushKey: PUSH_KEY });
    apple.gone.set('phone', Date.now() + 60_000);

    await runtime.sendApnsToVegaApps(NOTICE);
    await runtime.sendApnsToVegaApps(NOTICE);

    expect(apple.received).toHaveLength(1);
  });

  it('keeps a phone that registered after the moment Apple names, and reaches it once Apple accepts', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { pushKey: PUSH_KEY });
    apple.gone.set('phone', Date.UTC(2026, 11, 9));

    expect(await runtime.sendApnsToVegaApps(NOTICE)).toEqual({ accepted: 0, refusals: ['410 Unregistered'] });
    expect(warn.mock.calls).toEqual([['[APNs] push refused status=410 reason=Unregistered environment=sandbox since=2026-12-09T00:00:00.000Z']]);

    apple.gone.clear();
    expect(await runtime.sendApnsToVegaApps(NOTICE)).toEqual({ accepted: 1, refusals: [] });
  });

  it('without a key warns once and never falls back to the relay', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtime = createRuntime(apple, { config: null });
    await register(runtime, 'phone', { pushKey: PUSH_KEY });

    await runtime.sendApnsToVegaApps(NOTICE);
    await runtime.sendApnsToVegaApps(NOTICE);

    expect(apple.received).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn.mock.calls.filter(([text]) => text.includes('Vega notices need an APNs key'))).toHaveLength(1);
  });

  it('counts only the phones Apple accepted the notice for', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const runtime = createRuntime(apple);
    expect(await runtime.sendApnsToVegaApps(NOTICE)).toEqual({ accepted: 0, refusals: [] });
    await register(runtime, 'phone', { pushKey: PUSH_KEY });
    await register(runtime, 'old-vega', { pushKey: PUSH_KEY });
    apple.gone.set('old-vega');

    expect(await runtime.sendApnsToVegaApps(NOTICE)).toEqual({ accepted: 1, refusals: ['410 Unregistered'] });
  });

  it('counts no phone without a key or when Apple cannot be reached', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unconfigured = createRuntime(apple, { config: null });
    await register(unconfigured, 'phone', { pushKey: PUSH_KEY });
    expect(await unconfigured.sendApnsToVegaApps(NOTICE)).toEqual({ accepted: 0, refusals: ['no APNs key'] });

    const offline = createRuntime({ connect: () => http2.connect('http://127.0.0.1:1') });
    await register(offline, 'phone', { pushKey: PUSH_KEY });
    expect(await offline.sendApnsToVegaApps(NOTICE)).toEqual({ accepted: 0, refusals: ['Apple unreachable'] });
  });

  it('gives up on an Apple that never answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const silent = http2.createServer();
    const asked = new Promise((resolve) => silent.on('stream', (stream) => {
      stream.on('error', () => {});
      resolve();
    }));
    await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const runtime = createRuntime({ connect: () => http2.connect(`http://127.0.0.1:${silent.address().port}`) });
    await register(runtime, 'phone', { pushKey: PUSH_KEY });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sent = runtime.sendApnsToVegaApps(NOTICE);
      await asked;
      vi.advanceTimersByTime(10_000);
      expect(await sent).toEqual({ accepted: 0, refusals: ['no answer in time'] });
    } finally {
      vi.useRealTimers();
      silent.close();
    }
  });

  it("carries an agent's words sealed, with the session a tap opens", async () => {
    const runtime = createRuntime(apple);
    await register(runtime, 'phone', { pushKey: PUSH_KEY });

    await runtime.sendApnsToVegaApps(agentPhoneNotice({ title: 'Derleme bitti', sessionId: 'ses_1' }));

    const [{ body, payload }] = apple.received;
    expect(payload.aps.alert).toEqual({ title: 'Vega', body: 'Bir ajanın sana mesajı var.' });
    expect(body).not.toMatch(/Derleme|ses_1/);
    expect(openPushContent(PUSH_KEY, payload.enc)).toEqual({
      title: 'Derleme bitti',
      body: '',
      data: { kind: 'agent', hostId: 'local', sessionId: 'ses_1' },
    });
  });
});

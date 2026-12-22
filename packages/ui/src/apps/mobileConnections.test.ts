import { describe, expect, mock, test } from 'bun:test';

import { adoptRelayTunnel, getActiveRelayTunnel } from '@/lib/relay/runtime-tunnel';
import type { RelayTunnelClient } from '@/lib/relay/tunnel-client';
import { getRuntimeApiBaseUrl, switchRuntimeEndpoint } from '@/lib/runtime-switch';

import { autoConnectLastInstance, buildMobilePasswordLoginBody, connectSavedMobileConnection, createMobilePasswordOperationTracker, editedConnectionCandidates, refreshedConnectionCandidates, isActiveRuntimeConnection, loadMobileConnections, migrateLegacyInlineTokenRecords, readMobileLoginFailure, upsertMobileConnection, validateMobileConnectionSession, type MobileRelayConfig } from './mobileConnections';

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;

const createLocalStorageStub = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
};

const installTestWindow = (native = false) => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    // An event target, so a runtime switch can announce itself.
    value: Object.assign(new EventTarget(), {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      location: { protocol: 'https:' },
      Capacitor: { isNativePlatform: () => native },
      localStorage: createLocalStorageStub(),
    }),
  });
};

const restoreGlobals = () => {
  globalThis.fetch = originalFetch;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
};

const STORAGE_KEY = 'openchamber.mobile.connections.v1';

const testRelay: MobileRelayConfig = {
  relayUrl: 'wss://relay.example/tunnel',
  serverId: 'srv_test123',
  hostEncPubJwk: { kty: 'EC', crv: 'P-256', x: 'eHhY', y: 'eVlZ' },
};

describe('mobile connection storage', () => {
  test('malformed persisted direct addresses do not block valid ordered backups', async () => {
    try {
      installTestWindow();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([{
        id: 'failover', label: 'Failover', lastUsedAt: 1,
        candidates: [
          { kind: 'direct', url: 'http://[' },
          { kind: 'direct', url: 'file:///tmp/host' },
          { kind: 'direct', url: 'http://backup.example:3000' },
          { kind: 'direct', url: 'http://backup.example:3000/' },
        ],
      }]));
      const [saved] = await loadMobileConnections();
      expect(saved?.candidates).toEqual([{ kind: 'direct', url: 'http://backup.example:3000' }]);
    } finally { restoreGlobals(); }
  });

  test('saved direct identity skips a wrong host without sending its token and tries backups in order', async () => {
    try {
      installTestWindow();
      const urls = ['http://primary.example:3000', 'http://wrong.example:3000', 'http://backup.example:3000'];
      await upsertMobileConnection({ id: 'ordered', label: 'Ordered', serverId: 'srv_expected', clientToken: 'oc_client_ordered', candidates: urls.map((url) => ({ kind: 'direct', url })) });
      const requests: Array<{ url: string; authorization: string | null }> = [];
      globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, authorization: new Headers(init?.headers).get('Authorization') });
        if (url.startsWith(urls[0])) throw new TypeError('offline');
        if (url.endsWith('/health')) return Response.json({ serverId: url.startsWith(urls[1]) ? 'srv_other' : 'srv_expected' });
        return Response.json({ authenticated: true, scope: 'client' });
      }, { preconnect: async () => {} });
      expect(await connectSavedMobileConnection('ordered')).toEqual({ status: 'connected' });
      expect(requests.map(({ url }) => url).slice(0, 4)).toEqual([`${urls[0]}/health`, `${urls[1]}/health`, `${urls[2]}/health`, `${urls[2]}/auth/session`]);
      expect(requests.filter(({ url }) => url.endsWith('/health')).every(({ authorization }) => authorization === null)).toBe(true);
      expect(requests[3]?.authorization).toBe('Bearer oc_client_ordered');
      expect(getRuntimeApiBaseUrl()).toBe(urls[2]);
      expect((await loadMobileConnections())[0]?.candidates).toEqual(urls.map((url) => ({ kind: 'direct', url })));
    } finally { restoreGlobals(); }
  });

  test('all down preserves the saved address order and reports unreachable', async () => {
    try {
      installTestWindow();
      const urls = ['http://primary-down.example:3000', 'http://backup-down.example:3000'];
      await upsertMobileConnection({ id: 'down', label: 'Down', candidates: urls.map((url) => ({ kind: 'direct', url })) });
      const requests: string[] = [];
      globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => { requests.push(String(input)); throw new TypeError('offline'); }, { preconnect: async () => {} });
      expect(await connectSavedMobileConnection('down')).toEqual({ status: 'unreachable', label: 'Down' });
      expect(requests).toEqual(urls.map((url) => `${url}/health`));
      expect((await loadMobileConnections())[0]?.candidates).toEqual(urls.map((url) => ({ kind: 'direct', url })));
    } finally { restoreGlobals(); }
  });
  test('an edit orders the main address, then the failover addresses, then unpinned tunnels, then the relay', () => {
    const existing = {
      candidates: [
        { kind: 'direct' as const, url: 'http://192.168.1.56:3000' },
        { kind: 'direct' as const, url: 'https://old-pinned.example' },
        { kind: 'direct' as const, url: 'https://tunnel.example' },
        { kind: 'relay' as const, relay: testRelay },
      ],
      failoverUrls: ['https://old-pinned.example'],
    };
    expect(editedConnectionCandidates(existing, 'http://192.168.1.60:3000', ['http://100.64.0.2:3000', 'http://pi-ts:3000'])).toEqual([
      { kind: 'direct', url: 'http://192.168.1.60:3000' },
      { kind: 'direct', url: 'http://100.64.0.2:3000' },
      { kind: 'direct', url: 'http://pi-ts:3000' },
      { kind: 'direct', url: 'https://tunnel.example' },
      { kind: 'relay', relay: testRelay },
    ]);
    expect(editedConnectionCandidates(null, 'http://192.168.1.60:3000', ['http://100.64.0.2:3000'])).toEqual([
      { kind: 'direct', url: 'http://192.168.1.60:3000' },
      { kind: 'direct', url: 'http://100.64.0.2:3000' },
    ]);
  });

  test('a LAN refresh from the server keeps the failover addresses the user pinned', () => {
    const active = {
      candidates: [
        { kind: 'direct' as const, url: 'http://192.168.1.56:3000' },
        { kind: 'direct' as const, url: 'http://100.64.0.2:3000' },
        { kind: 'direct' as const, url: 'https://tunnel.example' },
        { kind: 'relay' as const, relay: testRelay },
      ],
      failoverUrls: ['http://100.64.0.2:3000'],
    };
    expect(refreshedConnectionCandidates(active, ['http://192.168.1.70:3000'], testRelay)).toEqual([
      { kind: 'direct', url: 'http://192.168.1.70:3000' },
      { kind: 'direct', url: 'http://100.64.0.2:3000' },
      { kind: 'direct', url: 'https://tunnel.example' },
      { kind: 'relay', relay: testRelay },
    ]);
  });

  test('failover addresses persist across reconnects, and a record without them still opens', async () => {
    try {
      installTestWindow();
      const candidates = [{ kind: 'direct' as const, url: 'http://primary.example:3000' }, { kind: 'direct' as const, url: 'http://backup.example:3000' }];
      await upsertMobileConnection({ id: 'pinned', label: 'Pinned', candidates, failoverUrls: ['http://backup.example:3000'] });
      await upsertMobileConnection({ id: 'pinned', label: 'Pinned', candidates });
      expect((await loadMobileConnections())[0]?.failoverUrls).toEqual(['http://backup.example:3000']);

      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([{ id: 'legacy', label: 'Legacy', lastUsedAt: 1, candidates: [{ kind: 'direct', url: 'http://legacy.example:3000' }] }]));
      const [legacy] = await loadMobileConnections();
      expect(legacy?.candidates).toEqual([{ kind: 'direct', url: 'http://legacy.example:3000' }]);
      expect(legacy?.failoverUrls).toBeUndefined();
    } finally { restoreGlobals(); }
  });

  test('native LAN metadata keeps both instances and their secure-token flags', async () => {
    try {
      installTestWindow(true);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
        {
          id: 'native-a', label: 'Server A', lastUsedAt: 10, hasToken: true,
          candidates: [{ kind: 'direct', url: 'http://192.168.1.10:2606' }],
        },
      ]));
      await upsertMobileConnection({
        label: 'Server B',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.20:2606' }],
      });

      const reloaded = await loadMobileConnections();
      expect(reloaded).toHaveLength(2);
      expect(reloaded.find((connection) => connection.id === 'native-a')).toMatchObject({
        label: 'Server A', hasToken: true,
        candidates: [{ kind: 'direct', url: 'http://192.168.1.10:2606' }],
      });
      expect(reloaded.find((connection) => connection.label === 'Server B')?.id).not.toBe('native-a');
      expect(reloaded.every((connection) => connection.clientToken === undefined)).toBe(true);
    } finally {
      restoreGlobals();
    }
  });

  test('LAN servers keep separate identities and credentials after re-pairing and reload', async () => {
    try {
      installTestWindow();
      const first = await upsertMobileConnection({
        label: 'Server A',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.10:2606' }],
        clientToken: 'token-a',
      });
      const firstId = first[0]?.id;
      const second = await upsertMobileConnection({
        label: 'Server B',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.20:2606' }],
        clientToken: 'token-b',
      });
      expect(second).toHaveLength(2);
      const secondId = second[0]?.id;
      expect(secondId).not.toBe(firstId);

      await upsertMobileConnection({
        label: 'Server A paired again',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.10:2606/' }],
        clientToken: 'token-a-new',
      });

      const reloaded = await loadMobileConnections();
      expect(reloaded).toHaveLength(2);
      expect(reloaded.find((connection) => connection.id === firstId)).toMatchObject({
        label: 'Server A paired again', clientToken: 'token-a-new',
      });
      expect(reloaded.find((connection) => connection.id === secondId)).toMatchObject({
        label: 'Server B', clientToken: 'token-b',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.20:2606' }],
      });
    } finally {
      restoreGlobals();
    }
  });

  test('adding a LAN server preserves a legacy saved LAN server', async () => {
    try {
      installTestWindow();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
        { id: 'legacy-a', label: 'Server A', url: 'http://192.168.1.10:2606', lastUsedAt: 10, clientToken: 'token-a' },
      ]));
      await upsertMobileConnection({
        label: 'Server B',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.20:2606' }],
        clientToken: 'token-b',
      });

      const reloaded = await loadMobileConnections();
      expect(reloaded).toHaveLength(2);
      expect(reloaded.find((connection) => connection.id === 'legacy-a')).toMatchObject({
        label: 'Server A', clientToken: 'token-a',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.10:2606' }],
      });
    } finally {
      restoreGlobals();
    }
  });

  test('relay servers stay distinct and re-pair by server identity when the LAN address changes', async () => {
    try {
      installTestWindow();
      const first = await upsertMobileConnection({
        label: 'Server A',
        candidates: [
          { kind: 'direct', url: 'http://192.168.1.10:2606' },
          { kind: 'relay', relay: testRelay },
        ],
        clientToken: 'token-a',
      });
      const firstId = first[0]?.id;
      const secondRelay = { ...testRelay, serverId: 'srv_second' };
      const second = await upsertMobileConnection({
        label: 'Server B',
        candidates: [{ kind: 'relay', relay: secondRelay }],
        clientToken: 'token-b',
      });
      const secondId = second[0]?.id;
      expect(second).toHaveLength(2);
      expect(secondId).not.toBe(firstId);

      await upsertMobileConnection({
        label: 'Server A paired again',
        candidates: [
          { kind: 'direct', url: 'http://192.168.1.30:2606' },
          { kind: 'relay', relay: testRelay },
        ],
        clientToken: 'token-a-new',
      });

      const reloaded = await loadMobileConnections();
      expect(reloaded).toHaveLength(2);
      expect(reloaded.find((connection) => connection.id === firstId)).toMatchObject({
        label: 'Server A paired again', clientToken: 'token-a-new',
        candidates: [
          { kind: 'direct', url: 'http://192.168.1.30:2606' },
          { kind: 'relay', relay: testRelay },
        ],
      });
      expect(reloaded.find((connection) => connection.id === secondId)).toMatchObject({
        label: 'Server B', clientToken: 'token-b',
        candidates: [{ kind: 'relay', relay: secondRelay }],
      });
    } finally {
      restoreGlobals();
    }
  });

  test('LAN servers that advertise the same container address stay separate by server identity', async () => {
    try {
      installTestWindow();
      const serverA: Parameters<typeof upsertMobileConnection>[0]['candidates'] = [{ kind: 'direct', url: 'http://172.17.0.2:3000' }, { kind: 'direct', url: 'http://192.168.1.10:3000' }];
      const first = await upsertMobileConnection({ label: 'Server A', candidates: serverA, serverId: 'srv-a', clientToken: 'token-a' });
      const firstId = first[0]?.id;
      const second = await upsertMobileConnection({
        label: 'Server B',
        candidates: [{ kind: 'direct', url: 'http://172.17.0.2:3000' }, { kind: 'direct', url: 'http://192.168.1.20:3000' }],
        serverId: 'srv-b',
        clientToken: 'token-b',
      });
      expect(second).toHaveLength(2);

      // Tapping A's row reconnects by id, with no serverId: it keeps A's identity
      // and leaves B, which shares the container address, alone.
      await upsertMobileConnection({ id: firstId, label: 'Server A', candidates: serverA });
      await upsertMobileConnection({ label: 'Server A paired again', candidates: serverA, serverId: 'srv-a', clientToken: 'token-a-new' });

      const reloaded = await loadMobileConnections();
      expect(reloaded).toHaveLength(2);
      expect(reloaded.find((connection) => connection.id === firstId)).toMatchObject({
        label: 'Server A paired again', serverId: 'srv-a', clientToken: 'token-a-new',
      });
      expect(reloaded.find((connection) => connection.id !== firstId)).toMatchObject({
        label: 'Server B', serverId: 'srv-b', clientToken: 'token-b',
      });
    } finally {
      restoreGlobals();
    }
  });

  test('only the server auto-connect reached shows as active when two share an address', async () => {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('http://172.17.0.2:3000')) throw new TypeError('unreachable');
      if (url.endsWith('/health')) return Response.json({ status: 'ok', serverId: 'srv-b' });
      if (url.endsWith('/auth/session')) return Response.json({ authenticated: true, scope: 'client' });
      return new Response(null, { status: 404 });
    });
    try {
      installTestWindow();
      globalThis.fetch = fetchMock as typeof fetch;
      await upsertMobileConnection({
        label: 'Server A',
        candidates: [{ kind: 'direct', url: 'http://172.17.0.2:3000' }, { kind: 'direct', url: 'http://192.168.1.10:3000' }],
        serverId: 'srv-a',
        clientToken: 'token-a',
      });
      await upsertMobileConnection({
        label: 'Server B',
        candidates: [{ kind: 'direct', url: 'http://172.17.0.2:3000' }, { kind: 'direct', url: 'http://192.168.1.20:3000' }],
        serverId: 'srv-b',
        clientToken: 'token-b',
      });

      expect(await autoConnectLastInstance({ fast: false })).toEqual({ status: 'connected' });
      const saved = await loadMobileConnections();
      expect(saved).toHaveLength(2);
      expect(saved.filter(isActiveRuntimeConnection).map((connection) => connection.label)).toEqual(['Server B']);
    } finally {
      switchRuntimeEndpoint({ apiBaseUrl: '', clientToken: null });
      restoreGlobals();
    }
  });

  test('cancellation invalidates an in-flight password completion', async () => {
    const tracker = createMobilePasswordOperationTracker();
    const operation = tracker.begin();
    let resolveLogin: () => void = () => {
      throw new Error('Login was not started');
    };
    let switchedRuntime = false;
    const completion = new Promise<void>((resolve) => { resolveLogin = resolve; }).then(() => {
      if (tracker.isCurrent(operation)) switchedRuntime = true;
    });

    tracker.cancel();
    resolveLogin();
    await completion;

    expect(switchedRuntime).toBe(false);
  });

  test('removes inline tokens only after each secure migration succeeds', async () => {
    const result = await migrateLegacyInlineTokenRecords([
      { id: 'ok', url: 'http://ok.example', clientToken: 'token-ok' },
      { id: 'failed', url: 'http://failed.example', clientToken: 'token-failed' },
    ], async (url) => url.includes('ok.example'));

    expect(result.migrated).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.records[0]).toEqual({ id: 'ok', url: 'http://ok.example', hasToken: true });
    expect(result.records[1]).toEqual({ id: 'failed', url: 'http://failed.example', clientToken: 'token-failed' });
  });

  test('entries persisted before candidates migrate to a single direct candidate', async () => {
    try {
      installTestWindow();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
        { id: 'a', label: 'Home', url: 'http://192.168.1.10:2606', lastUsedAt: 10, clientToken: 'tok-a' },
        { id: 'b', label: 'Work', url: 'http://work.example', lastUsedAt: 5 },
      ]));

      const connections = await loadMobileConnections();
      expect(connections).toHaveLength(2);
      const home = connections.find((c) => c.id === 'a')!;
      expect(home.candidates).toEqual([{ kind: 'direct', url: 'http://192.168.1.10:2606' }]);
      expect(home.clientToken).toBe('tok-a');
    } finally {
      restoreGlobals();
    }
  });

  test('a relay device round-trips its candidate + token', async () => {
    try {
      installTestWindow();

      await upsertMobileConnection({
        label: 'My Desktop',
        candidates: [{ kind: 'relay', relay: testRelay }],
        clientToken: 'oc_client_secret',
      });

      const connections = await loadMobileConnections();
      expect(connections).toHaveLength(1);
      const saved = connections[0]!;
      expect(saved.candidates).toEqual([{ kind: 'relay', relay: testRelay }]);
      // Web surface: token stays inline like direct connections.
      expect(saved.clientToken).toBe('oc_client_secret');

      // Persisted metadata carries only the three transport fields — no grant/token.
      const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '[]') as Array<Record<string, unknown>>;
      const rawCandidate = (raw[0].candidates as Array<Record<string, unknown>>)[0];
      expect(rawCandidate.kind).toBe('relay');
      expect(Object.keys(rawCandidate.relay as object).sort()).toEqual(['hostEncPubJwk', 'relayUrl', 'serverId']);
    } finally {
      restoreGlobals();
    }
  });

  test('a multi-transport device persists all candidates in order (LAN then relay)', async () => {
    try {
      installTestWindow();
      await upsertMobileConnection({
        label: 'Both',
        candidates: [{ kind: 'direct', url: 'http://192.168.1.5:2606' }, { kind: 'relay', relay: testRelay }],
        clientToken: 'tok',
      });

      const connections = await loadMobileConnections();
      expect(connections[0]?.candidates.map((c) => c.kind)).toEqual(['direct', 'relay']);
    } finally {
      restoreGlobals();
    }
  });

  test('a legacy relay entry with malformed transport config is dropped, direct entries survive', async () => {
    try {
      installTestWindow();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
        { id: 'bad', label: 'Broken', lastUsedAt: 20, mode: 'relay', relay: { relayUrl: 'wss://relay.example' } },
        { id: 'ok', label: 'Home', url: 'http://192.168.1.10:2606', lastUsedAt: 10 },
      ]));

      const connections = await loadMobileConnections();
      expect(connections).toHaveLength(1);
      expect(connections[0]?.id).toBe('ok');
      expect(connections[0]?.candidates[0]?.kind).toBe('direct');
    } finally {
      restoreGlobals();
    }
  });

  test('relay and direct devices dedupe independently by candidate identity', async () => {
    try {
      installTestWindow();
      await upsertMobileConnection({ label: 'Direct', candidates: [{ kind: 'direct', url: 'http://host.example' }] });
      await upsertMobileConnection({ label: 'Relay', candidates: [{ kind: 'relay', relay: testRelay }] });
      await upsertMobileConnection({ label: 'Relay renamed', candidates: [{ kind: 'relay', relay: testRelay }] });

      const connections = await loadMobileConnections();
      expect(connections).toHaveLength(2);
      const relayEntries = connections.filter((c) => c.candidates.some((x) => x.kind === 'relay'));
      expect(relayEntries).toHaveLength(1);
      expect(relayEntries[0]?.label).toBe('Relay renamed');
    } finally {
      restoreGlobals();
    }
  });
});

describe('validateMobileConnectionSession', () => {
  test('accepts a reachable authenticated runtime', async () => {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/health')) return Response.json({ ok: true });
      if (url.endsWith('/auth/session')) return Response.json({ authenticated: true, scope: 'client' });
      return new Response(null, { status: 404 });
    });
    try {
      installTestWindow();
      globalThis.fetch = fetchMock as typeof fetch;

      const result = await validateMobileConnectionSession({ url: 'https://runtime.example', clientToken: 'token' });
      expect(result).toBe(true);
    } finally {
      restoreGlobals();
    }
  });

  test('rejects unreachable runtimes', async () => {
    try {
      installTestWindow();
      globalThis.fetch = mock(async () => new Response(null, { status: 503 })) as typeof fetch;

      const result = await validateMobileConnectionSession({ url: 'https://runtime.example', clientToken: 'token' });
      expect(result).toBe(false);
    } finally {
      restoreGlobals();
    }
  });

  test('rejects invalid or unauthenticated sessions', async () => {
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/health')) return Response.json({ ok: true });
      return Response.json({ authenticated: false }, { status: 401 });
    });
    try {
      installTestWindow();
      globalThis.fetch = fetchMock as typeof fetch;

      const result = await validateMobileConnectionSession({ url: 'https://runtime.example', clientToken: 'expired' });
      expect(result).toBe(false);
    } finally {
      restoreGlobals();
    }
  });

  test('never treats a pairing link or other non-http scheme as a server address', async () => {
    const requested: string[] = [];
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return Response.json({ ok: true, authenticated: true });
    });
    try {
      installTestWindow();
      globalThis.fetch = fetchMock as typeof fetch;

      expect(await validateMobileConnectionSession({ url: 'openchamber://connect?v=2&p=eyJ2IjoyfQ' })).toBe(false);
      expect(await validateMobileConnectionSession({ url: 'ftp://runtime.example' })).toBe(false);
      expect(requested).toHaveLength(0);
    } finally {
      restoreGlobals();
    }
  });

  test('still accepts a bare host:port address', async () => {
    const requested: string[] = [];
    const fetchMock = mock(async (input: RequestInfo | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith('/health')) return Response.json({ ok: true });
      return Response.json({ authenticated: true, scope: 'client' });
    });
    try {
      installTestWindow();
      globalThis.fetch = fetchMock as typeof fetch;

      expect(await validateMobileConnectionSession({ url: '192.168.1.10:2606', clientToken: 'token' })).toBe(true);
      expect(requested[0]).toBe('http://192.168.1.10:2606/health');
    } finally {
      restoreGlobals();
    }
  });
});

// The tunnel client imports the host key before it dials, so it must be real.
const relayHostKeys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const liveRelay: MobileRelayConfig = { ...testRelay, hostEncPubJwk: await crypto.subtle.exportKey('jwk', relayHostKeys.publicKey) };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('relay probe while the runtime is on the relay', () => {
  const originalWebSocket = globalThis.WebSocket;

  // Every relay dial from this device. The hosted relay keeps one client leg per
  // server, so a dial here would replace the runtime's live leg.
  const dials: string[] = [];
  // How the relay answers each dial.
  let relayCloseCode = 4002;
  class RecordingRelaySocket {
    binaryType = 'blob';
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    constructor(url: string) {
      dials.push(url);
      const code = relayCloseCode;
      setTimeout(() => this.onclose?.({ code, reason: '' }), 0);
    }
    send() {}
    close() {}
  }

  const connectThroughRuntimeTunnel = (answer: (path: string) => Promise<Response>) => {
    const requests: string[] = [];
    let closed = 0;
    const tunnel: RelayTunnelClient = {
      fetch: (input) => {
        requests.push(String(input));
        return answer(String(input));
      },
      openWebSocket() { throw new Error('the probe opens no socket'); },
      getStatus: () => ({ state: 'connected' }),
      subscribeStatus: () => () => undefined,
      retry: () => undefined,
      close: () => { closed += 1; },
    };
    adoptRelayTunnel(liveRelay, tunnel);
    switchRuntimeEndpoint({ apiBaseUrl: 'https://localhost', clientToken: null, runtimeKey: 'relay-device', relay: liveRelay });
    return { requests, closedCount: () => closed };
  };

  const installRelayWindow = () => {
    dials.length = 0;
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: RecordingRelaySocket });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        location: { protocol: 'https:', origin: 'https://localhost' },
        Capacitor: { isNativePlatform: () => false },
        localStorage: createLocalStorageStub(),
      }),
    });
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
      { id: 'relay-device', label: 'Relay', lastUsedAt: 1, candidates: [{ kind: 'relay', relay: liveRelay }] },
    ]));
  };

  const restoreRelayGlobals = () => {
    relayCloseCode = 4002;
    switchRuntimeEndpoint({ apiBaseUrl: '', clientToken: null });
    Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: originalWebSocket });
    restoreGlobals();
  };

  test('a background auto-connect asks through the live tunnel and leaves it open', async () => {
    try {
      installRelayWindow();
      const runtime = connectThroughRuntimeTunnel(async () => Response.json({ authenticated: true, scope: 'client' }));

      const outcome = await autoConnectLastInstance({ fast: false, skipIfConnected: true });

      expect(outcome).toEqual({ status: 'no-candidate' });
      expect(runtime.requests).toContain('/auth/session');
      expect(dials).toEqual([]);
      expect(runtime.closedCount()).toBe(0);
      expect(getActiveRelayTunnel()?.getStatus().state).toBe('connected');
    } finally {
      restoreRelayGlobals();
    }
  });

  test('a late relay answer after a direct win leaves the borrowed tunnel open', async () => {
    let relayAnswered = false;
    try {
      installRelayWindow();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify([
        { id: 'relay-device', label: 'Relay', lastUsedAt: 1, candidates: [{ kind: 'direct', url: 'https://lan.example' }, { kind: 'relay', relay: liveRelay }] },
      ]));
      // Direct answers after the relay head start, the relay a moment later:
      // the relay result arrives once the race has settled on direct.
      Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/health')) {
          await sleep(1_700);
          return Response.json({ ok: true, serverId: liveRelay.serverId });
        }
        return Response.json({ authenticated: true, scope: 'client' });
      } });
      const runtime = connectThroughRuntimeTunnel(async (path) => {
        if (path !== '/auth/session') return Response.json({});
        await sleep(600);
        relayAnswered = true;
        return Response.json({ authenticated: true, scope: 'client' });
      });

      const outcome = await autoConnectLastInstance({ fast: false, skipIfConnected: true });
      while (!relayAnswered) await sleep(20);
      await sleep(0);

      expect(outcome).toEqual({ status: 'no-candidate' });
      expect(runtime.requests).toContain('/auth/session');
      expect(dials).toEqual([]);
      expect(runtime.closedCount()).toBe(0);
    } finally {
      restoreRelayGlobals();
    }
  });

  test('a probe dials its own tunnel only when the live one gives no answer', async () => {
    try {
      installRelayWindow();
      const runtime = connectThroughRuntimeTunnel(async () => { throw new Error('relay tunnel reset'); });

      const outcome = await autoConnectLastInstance({ fast: true, skipIfConnected: true });

      expect(outcome.status).toBe('unreachable');
      expect(runtime.requests).toContain('/auth/session');
      expect(dials).toHaveLength(1);
      expect(runtime.closedCount()).toBe(0);
    } finally {
      restoreRelayGlobals();
    }
  });

  test('a relay refusal over its limits is reported as such, after a single dial', async () => {
    try {
      installRelayWindow();
      relayCloseCode = 4029;

      const outcome = await autoConnectLastInstance({ fast: false });

      expect(outcome).toEqual({ status: 'relay-limit', label: 'Relay' });
      expect(dials).toHaveLength(1);
    } finally {
      restoreRelayGlobals();
    }
  });

  test('a relay refusal for another reason stays unreachable', async () => {
    try {
      installRelayWindow();
      relayCloseCode = 4002;

      const outcome = await autoConnectLastInstance({ fast: true });

      expect(outcome).toEqual({ status: 'unreachable', label: 'Relay' });
    } finally {
      restoreRelayGlobals();
    }
  });
});

describe('mobile password login with an authenticator code', () => {
  test('sends the code only when one was entered', () => {
    installTestWindow();
    try {
      expect(JSON.parse(buildMobilePasswordLoginBody('ui-secret', ''))).not.toHaveProperty('totpCode');
      expect(JSON.parse(buildMobilePasswordLoginBody('ui-secret', ' 123456 '))).toMatchObject({
        password: 'ui-secret',
        totpCode: '123456',
        issueClientToken: true,
        clientKind: 'mobile',
      });
    } finally {
      restoreGlobals();
    }
  });

  test('tells a code request apart from a wrong password', async () => {
    expect(await readMobileLoginFailure(Response.json({ error: 'Invalid credentials', totpRequired: true, attemptsRemaining: 1 }, { status: 401 })))
      .toEqual({ totpRequired: true, attemptsRemaining: 1 });
    expect(await readMobileLoginFailure(Response.json({ error: 'Invalid credentials' }, { status: 401 }))).toEqual({});
    expect(await readMobileLoginFailure(Response.json({ error: 'Too many', retryAfter: 300 }, { status: 429 }))).toEqual({ retryAfter: 300 });
    expect(await readMobileLoginFailure(new Response('rate limited', { status: 429 }))).toEqual({});
  });
});

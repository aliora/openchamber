import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { askingPermissionMode, createHostRegistry, readVegaHosts } from './hosts.js';

const CLAUDE_CONTROLS = {
  engine: 'claude',
  permissionModes: [
    { id: 'dontAsk', tier: 'ask' },
    { id: 'manual', tier: 'ask' },
    { id: 'auto', tier: 'auto' },
  ],
};

const readBody = (req) =>
  new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => resolve(body ? JSON.parse(body) : undefined));
  });

const servers = [];

const startHost = async ({ patchFails = false, ignorePatch = false, dropsGuard = false, engine = 'claude' } = {}) => {
  const calls = [];
  const sseClients = new Set();
  const session = { id: 's-1', engine, permissionMode: 'auto' };
  const server = http.createServer(async (req, res) => {
    const body = await readBody(req);
    calls.push({ method: req.method, url: req.url, body, auth: req.headers.authorization });
    const json = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    if (req.url === '/api/global/event') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': keep-alive\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (req.url === '/api/openchamber/control') {
      if (body.action === 'session.create') return json(200, { sessionId: session.id, directory: body.input.directory });
      return json(200, { echoed: body });
    }
    if (req.url === '/api/session' && req.method === 'POST') {
      Object.assign(session, { title: body.title, parentID: body.parentID, accountId: body.accountId ?? 'default' });
      return json(200, { data: { ...session, directory: body.location.directory } });
    }
    if (req.url === '/api/engines/controls') return json(200, { data: [CLAUDE_CONTROLS, { engine: 'antigravity', permissionModes: [{ id: 'default', tier: 'read' }] }] });
    if (req.url === '/api/session/s-1' && req.method === 'GET') return json(200, { data: session });
    if (req.url === '/api/session/s-1' && req.method === 'PATCH') {
      if (patchFails) return json(400, { error: 'permission mode refused' });
      if (!ignorePatch) session.permissionMode = body.permissionMode;
      if (body.guarded && !dropsGuard) session.guarded = true;
      res.writeHead(204).end();
      return;
    }
    if (req.url === '/api/session/s-1/account' && req.method === 'POST') {
      session.accountId = body.accountId;
      return json(200, { data: session });
    }
    if (req.url === '/api/sessions/summary') return json(200, { sessions: [{ id: 's-1', state: 'waiting-input' }] });
    if (req.url === '/api/config/settings' && req.method === 'PUT') return json(200, { themeId: 'light', ...body });
    if (req.url.startsWith('/api/fs/raw')) {
      res.writeHead(206, { 'Content-Range': 'bytes 0-3/9000', 'Content-Type': 'text/plain' });
      res.end('boot');
      return;
    }
    if (req.url.includes('/reply') || req.url.endsWith('/prompt')) {
      res.writeHead(204).end();
      return;
    }
    json(404, { error: 'not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push({ server, sseClients });
  const url = `http://127.0.0.1:${server.address().port}`;
  const emit = (event) => {
    for (const client of sseClients) client.write(`event: message\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const dropStreams = () => {
    for (const client of sseClients) client.destroy();
  };
  return { url, calls, emit, dropStreams, session, connectedStreams: () => sseClients.size };
};

const waitFor = async (predicate, timeoutMs = 3000) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const registries = [];
const makeRegistry = (options) => {
  const registry = createHostRegistry(options);
  registries.push(registry);
  return registry;
};

afterEach(async () => {
  for (const registry of registries.splice(0)) registry.stop();
  for (const { server, sseClients } of servers.splice(0)) {
    for (const client of sseClients) client.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('askingPermissionMode', () => {
  it('picks manual for Claude and never dontAsk', () => {
    expect(askingPermissionMode(CLAUDE_CONTROLS)).toBe('manual');
    expect(() => askingPermissionMode({ engine: 'claude', permissionModes: [{ id: 'dontAsk', tier: 'ask' }] })).toThrow();
  });

  it('picks the asking mode of other engines and fails when there is none', () => {
    expect(askingPermissionMode({ engine: 'codex', permissionModes: [{ id: 'read-only', tier: 'read' }, { id: 'untrusted', tier: 'ask' }] })).toBe('untrusted');
    expect(() => askingPermissionMode({ engine: 'antigravity', permissionModes: [{ id: 'default', tier: 'read' }, { id: 'auto', tier: 'auto' }] })).toThrow(
      'no permission mode that asks',
    );
  });
});

describe('createHostRegistry', () => {
  it('posts control actions with the bearer token and refuses actions outside the allow-list', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url, token: 'tok' }] });

    const data = await registry.execute('pi5', 'session.status', { sessionId: 's-1' });

    expect(data).toEqual({ echoed: { action: 'session.status', input: { sessionId: 's-1' } } });
    expect(host.calls[0]).toMatchObject({ method: 'POST', url: '/api/openchamber/control', auth: 'Bearer tok' });
    await expect(registry.execute('pi5', 'session.moveToWorktree', {})).rejects.toThrow('action not allowed: session.moveToWorktree');
    expect(host.calls).toHaveLength(1);
  });

  it('tells the receiving agent that Vega passed the message on, and from which device it came', async () => {
    const host = await startHost();
    const speaker = { device: { name: 'phone', app: 'mobile', os: 'ios' }, sessionId: 'ses_brain' };
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url, token: 'tok' }], speakerOf: () => speaker });
    const via = { app: 'vega', host: os.hostname().replace(/\.local$/, '') };

    const { echoed } = await registry.execute('pi5', 'session.send', { sessionId: 's-1', prompt: 'go' });
    expect(echoed.origin).toEqual({ device: speaker.device, via: { ...via, sessionID: 'ses_brain' } });
    expect((await registry.execute('pi5', 'session.send', { sessionId: 'ses_brain', prompt: 'go' })).echoed.origin.via).toEqual(via);
  });

  it('sends the local host internal headers instead of a token', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'local', label: 'Mac', url: host.url, headers: { 'x-openchamber-internal-auth': 'c' } }] });
    await registry.execute('local', 'projects.list');
    expect(host.calls[0].auth).toBeUndefined();
  });

  it('creates a session without a prompt, switches it to the asking mode, and confirms it', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }] });

    const result = await registry.createRestrictedSession('pi5', { directory: '/srv/gate', title: 'Gate logları' });

    expect(result).toEqual({ sessionId: 's-1', directory: '/srv/gate', permissionMode: 'manual' });
    expect(host.calls[0]).toMatchObject({ method: 'POST', url: '/api/session', body: { location: { directory: '/srv/gate' }, title: 'Gate logları' } });
    expect(host.calls.find((call) => call.method === 'PATCH').body).toEqual({ permissionMode: 'manual', lean: true });
    expect(host.calls.some((call) => call.body?.input?.prompt)).toBe(false);
  });

  it('asks for a tool-less session only when told to', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }] });

    await registry.createRestrictedSession('pi5', { directory: '/srv/vega', title: 'Vega Yönetici', noTools: true, effort: 'low' });

    expect(host.calls.find((call) => call.method === 'PATCH').body).toEqual({ permissionMode: 'manual', lean: true, noTools: true, effort: 'low' });
  });

  it('fails without sending anything else when the mode switch is refused or does not stick', async () => {
    const refused = await startHost({ patchFails: true });
    const ignored = await startHost({ ignorePatch: true });
    const registry = makeRegistry({
      hosts: [
        { id: 'a', label: 'A', url: refused.url },
        { id: 'b', label: 'B', url: ignored.url },
      ],
    });

    await expect(registry.createRestrictedSession('a', { directory: '/x', title: 't' })).rejects.toThrow('permission mode refused');
    await expect(registry.createRestrictedSession('b', { directory: '/x', title: 't' })).rejects.toThrow('stayed auto');
    for (const host of [refused, ignored]) {
      expect(host.calls.filter((call) => call.body?.action === 'session.send')).toHaveLength(0);
    }
  });

  it('opens a brain session without lean, in the asked mode, on its account under its group', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }] });

    const result = await registry.createBrainSession('pi5', {
      directory: '/srv/vega',
      title: 'Vega · 22:40',
      model: 'anthropic/opus',
      accountId: 'acc-2',
      parentID: 'ses_home',
      permissionMode: 'bypassPermissions',
    });

    expect(result).toEqual({ sessionId: 's-1', directory: '/srv/vega', permissionMode: 'bypassPermissions' });
    expect(host.calls[0].body).toMatchObject({ title: 'Vega · 22:40', model: { providerID: 'anthropic', id: 'opus' }, accountId: 'acc-2', parentID: 'ses_home' });
    expect(host.calls.find((call) => call.method === 'PATCH').body).toEqual({ permissionMode: 'bypassPermissions', guarded: true });
    expect(host.calls.some((call) => call.url === '/api/engines/controls')).toBe(false);
  });

  it('fails when the brain session does not keep the asked mode', async () => {
    const host = await startHost({ ignorePatch: true });
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }] });
    await expect(registry.createBrainSession('pi5', { directory: '/x', title: 't', permissionMode: 'manual' })).rejects.toThrow('stayed auto');
  });

  it('fails when the host does not know the guard, so no brain runs without it', async () => {
    const host = await startHost({ dropsGuard: true });
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }] });
    await expect(registry.createBrainSession('pi5', { directory: '/x', title: 't', permissionMode: 'auto' })).rejects.toThrow('cannot ask before');
  });

  it('refuses an engine with no asking mode', async () => {
    const host = await startHost({ engine: 'antigravity' });
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }] });
    await expect(registry.createRestrictedSession('pi5', { directory: '/x', title: 't' })).rejects.toThrow('no permission mode');
    expect(host.calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('replies to forms and permissions and prompts on the engine routes', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }] });

    await registry.replyForm('pi5', 's-1', 'f-1', { env: 'prod' });
    await registry.replyForm('pi5', 's-1', 'f-2', { env: 'test' }, { name: 'phone', os: 'ios' });
    await registry.replyPermission('pi5', 's-1', 'p-1', 'once');
    await registry.promptSession('pi5', 's-1', { id: 'msg_a1', text: 'Devam et', device: { name: 'phone', os: 'ios' } });

    expect(host.calls).toEqual([
      expect.objectContaining({ method: 'POST', url: '/api/session/s-1/form/f-1/reply', body: { answer: { env: 'prod' }, origin: { via: { app: 'vega', host: expect.any(String) } } } }),
      expect.objectContaining({ url: '/api/session/s-1/form/f-2/reply', body: { answer: { env: 'test' }, origin: { device: { name: 'phone', os: 'ios' } } } }),
      expect.objectContaining({ method: 'POST', url: '/api/session/s-1/permission/p-1/reply', body: { decision: 'once' } }),
      expect.objectContaining({ method: 'POST', url: '/api/session/s-1/prompt', body: { id: 'msg_a1', text: 'Devam et', metadata: { openchamber: { origin: { device: { name: 'phone', os: 'ios' } } } } } }),
    ]);
  });

  it('reports an unreachable host as offline with a readable error', async () => {
    const registry = makeRegistry({ hosts: [{ id: 'msi', label: 'MSI', url: 'http://127.0.0.1:1' }] });
    await expect(registry.execute('msi', 'session.list')).rejects.toThrow('MSI is unreachable');
    expect(registry.list()).toEqual([{ id: 'msi', label: 'MSI', online: false }]);
  });

  it('says which machine and which status when a proxy answers for a machine that is away', async () => {
    const page = '<html><head><title>504 Gateway Time-out</title></head></html>';
    const answers = [[504, page], [503, '{"error":"busy"}'], [200, '<html></html>'], [200, '{"data":[]}']];
    const fetchImpl = async () => {
      const [status, body] = answers.shift();
      return new Response(body, { status });
    };
    const registry = createHostRegistry({ hosts: [{ id: 'msi', label: 'MSI', url: 'http://msi' }], fetchImpl });
    const isOnline = () => registry.list()[0].online;
    await expect(registry.getJson('msi', '/api/session')).rejects.toMatchObject({ message: 'MSI is unreachable: HTTP 504', status: 504 });
    expect(isOnline()).toBe(false);
    await expect(registry.getJson('msi', '/api/session')).rejects.toThrow('MSI: busy');
    expect(isOnline()).toBe(true);
    await expect(registry.getJson('msi', '/api/session')).rejects.toThrow('MSI: HTTP 200, not JSON');
    await expect(registry.getJson('msi', '/api/session')).resolves.toEqual({ data: [] });
  });

  it('streams global events and reconnects after a drop, telling the caller', async () => {
    const host = await startHost();
    const connects = [];
    const reconnects = [];
    const disconnects = [];
    const registry = makeRegistry({
      hosts: [{ id: 'pi5', label: 'Pi5', url: host.url }],
      onConnect: (hostId) => connects.push(hostId),
      onReconnect: (hostId) => reconnects.push(hostId),
      onDisconnect: (hostId) => disconnects.push(hostId),
    });
    const events = [];
    registry.subscribe('pi5', (event) => events.push(event));
    await waitFor(() => host.connectedStreams() === 1 && registry.list()[0].online);

    host.emit({ type: 'session.execution.succeeded', data: { sessionID: 's-1' } });
    await waitFor(() => events.length === 1);
    expect(events[0]).toEqual({ type: 'session.execution.succeeded', data: { sessionID: 's-1' } });

    host.dropStreams();
    await waitFor(() => reconnects.length === 1, 4000);
    expect(reconnects).toEqual(['pi5']);
    expect(disconnects).toEqual(['pi5']);
    expect(connects).toEqual(['pi5', 'pi5']);
  });

  // A hundred times as fast: 10 s to connect are 100 ms, 25 s of silence are 250 ms.
  const quickTimers = { setTimeout: (run, ms) => setTimeout(run, ms / 100), clearTimeout };
  const eventStream = (signal, text) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(text));
          signal.addEventListener('abort', () => controller.error(new Error('aborted')));
        },
      }),
    );
  const hanging = (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));

  it('takes a stream without its heartbeat for a lost machine, and does not wait for a hanging reconnect', async () => {
    const said = [];
    const answers = [(signal) => eventStream(signal, ': keep-alive\n\n'), hanging];
    const registry = makeRegistry({
      hosts: [{ id: 'pi5', label: 'Pi5', url: 'http://pi5' }],
      timers: quickTimers,
      fetchImpl: async (_url, { signal }) => (answers.shift() ?? ((later) => eventStream(later, 'event: message\n\n')))(signal),
      onConnect: () => said.push('connected'),
      onDisconnect: () => said.push('lost'),
    });
    registry.subscribe('pi5', () => {});
    await waitFor(() => said.length === 3, 4000);
    expect(said).toEqual(['connected', 'lost', 'connected']);
    // An engine that writes no heartbeat may stay silent.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(said).toHaveLength(3);
    expect(registry.list()[0].online).toBe(true);
  });

  it('tells of a loss again when only a request had found the machine back', async () => {
    const lost = [];
    let isUp = true;
    const registry = makeRegistry({
      hosts: [{ id: 'pi5', label: 'Pi5', url: 'http://pi5' }],
      timers: quickTimers,
      fetchImpl: async (url) => (isUp && !url.endsWith('/event') ? Response.json({}) : new Response('<html>', { status: 504 })),
      onDisconnect: (hostId) => lost.push(hostId),
    });
    registry.subscribe('pi5', () => {});
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(lost).toEqual([]);
    await registry.getJson('pi5', '/api/session');
    isUp = false;
    await waitFor(() => lost.length === 1, 4000);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(lost).toEqual(['pi5']);
  });
});

describe('createHostRegistry reads', () => {
  it('reads text and byte ranges with the host token, and reports errors by the host label', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url, token: 'tok', readRoots: ['/home/pi5/bots'] }] });
    expect(await registry.readBytes('pi5', '/api/fs/raw?path=%2Fa', { Range: 'bytes=0-3' })).toEqual({ body: Buffer.from('boot'), size: 9000 });
    expect(host.calls.at(-1).auth).toBe('Bearer tok');
    await expect(registry.readText('pi5', '/api/fs/missing')).rejects.toThrow('Pi5: not found');
    expect((await registry.openRaw('pi5', '/api/fs/missing')).status).toBe(404);
    expect(registry.readRootsOf('pi5')).toEqual(['/home/pi5/bots']);
  });

  it('reads JSON, writes settings and runs scheduled task actions with the host token', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url, token: 'tok' }] });
    expect(await registry.getJson('pi5', '/api/sessions/summary')).toEqual({ sessions: [{ id: 's-1', state: 'waiting-input' }] });
    expect(await registry.putSettings('pi5', { notificationsEnabled: false })).toEqual({ themeId: 'light', notificationsEnabled: false });
    expect(host.calls.at(-1)).toMatchObject({ method: 'PUT', url: '/api/config/settings', auth: 'Bearer tok', body: { notificationsEnabled: false } });
    for (const action of ['schedule.list', 'schedule.run', 'schedule.toggle']) {
      expect(await registry.execute('pi5', action, { projectId: 'p' })).toEqual({ echoed: { action, input: { projectId: 'p' } } });
    }
    await expect(registry.execute('pi5', 'schedule.delete', { projectId: 'p' })).rejects.toThrow('action not allowed: schedule.delete');
  });

  it('tells whether a session still asks before every tool', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url, token: 'tok' }] });
    expect(await registry.sessionAsks('pi5', 's-1')).toBe(false);
    await registry.createRestrictedSession('pi5', { directory: '/srv/gate', title: 'Gate' });
    expect(await registry.sessionAsks('pi5', 's-1')).toBe(true);
  });

  it('opens a restricted session on its account under its group, reads its parent and title, moves the parent, and moves a session to another account', async () => {
    const host = await startHost();
    const registry = makeRegistry({ hosts: [{ id: 'pi5', label: 'Pi5', url: host.url, token: 'tok' }] });
    await registry.createRestrictedSession('pi5', { directory: '/srv/gate', title: 'Gate', model: 'anthropic/opus', accountId: 'acc-2', parentID: 'home-1' });
    expect(host.calls[0]).toMatchObject({
      method: 'POST',
      url: '/api/session',
      auth: 'Bearer tok',
      body: { location: { directory: '/srv/gate' }, title: 'Gate', model: { providerID: 'anthropic', id: 'opus' }, accountId: 'acc-2', parentID: 'home-1' },
    });
    expect(await registry.sessionParent('pi5', 's-1')).toBe('home-1');
    expect(await registry.sessionTitle('pi5', 's-1')).toBe('Gate');
    await registry.setSessionParent('pi5', 's-1', 'home-2');
    expect(host.calls.at(-1)).toMatchObject({ method: 'PATCH', url: '/api/session/s-1', body: { parentID: 'home-2' } });
    expect(await registry.createGroupSession('pi5', { directory: '/srv', title: 'Vega' })).toBe('s-1');
    expect(host.calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/session', body: { location: { directory: '/srv' }, title: 'Vega' } });
    await registry.setSessionAccount('pi5', 's-1', 'default');
    expect(host.calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/session/s-1/account', body: { accountId: 'default' } });
  });
});

describe('readVegaHosts', () => {
  it('reads remote hosts, treats a missing file as none, and rejects a bad entry', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vega-hosts-'));
    expect(await readVegaHosts(dir)).toEqual([]);

    await fs.writeFile(path.join(dir, 'vega-hosts.json'), JSON.stringify([{ id: 'pi5', label: 'Pi5', url: 'http://pi5:3000/', token: 't' }]));
    expect(await readVegaHosts(dir)).toEqual([{ id: 'pi5', label: 'Pi5', url: 'http://pi5:3000', token: 't' }]);

    await fs.writeFile(path.join(dir, 'vega-hosts.json'), JSON.stringify([{ id: 'pi5', url: 'http://pi5:3000', readRoots: ['/home/pi5/bots'] }]));
    expect((await readVegaHosts(dir))[0].readRoots).toEqual(['/home/pi5/bots']);

    await fs.writeFile(path.join(dir, 'vega-hosts.json'), JSON.stringify([{ id: 'local', url: 'http://x' }]));
    await expect(readVegaHosts(dir)).rejects.toThrow('entry 0');
  });
});

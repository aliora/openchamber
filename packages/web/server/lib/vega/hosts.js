import fs from 'node:fs/promises';
import path from 'node:path';

import { hostName } from '../engine/prompt-origin.js';

export const LOCAL_HOST_ID = 'local';
const ALLOWED_ACTIONS = new Set([
  'projects.list',
  'session.list',
  'session.status',
  'session.create',
  'session.send',
  'session.messages',
  'file.open',
  'schedule.list',
  'schedule.run',
  'schedule.toggle',
]);

// A proxy in front of a machine that is away answers in its place, with a page of its own.
const GATEWAY_STATUSES = new Set([502, 503, 504]);
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000];
// A proxy holds a request to a vanished machine for a minute or more before it gives up.
const CONNECT_MS = 10_000;
// The engine writes a comment line every 10 s; two missed ones mean nobody is there.
const SILENT_MS = 25_000;
const ASK_TIER = 'ask';
// Same tier as "ask", but these modes answer every request themselves instead of asking anyone.
const NON_ASKING_MODES = new Set(['dontAsk']);
const PREFERRED_ASKING_MODE = { claude: 'manual' };

/** Whether a session in this mode stops before every tool and waits for someone's answer. */
export const asksBeforeTools = (engineControls, modeId) =>
  !NON_ASKING_MODES.has(modeId) && (engineControls?.permissionModes ?? []).some((mode) => mode.id === modeId && mode.tier === ASK_TIER);

/** The permission mode a session started by Vega runs in: one that asks the user before every tool. */
export function askingPermissionMode(engineControls) {
  const preferred = PREFERRED_ASKING_MODE[engineControls.engine];
  const modes = engineControls.permissionModes ?? [];
  if (preferred) {
    if (modes.some((mode) => mode.id === preferred && mode.tier === ASK_TIER)) return preferred;
    throw new Error(`${engineControls.engine} has no "${preferred}" permission mode`);
  }
  const asking = modes.find((mode) => mode.tier === ASK_TIER && !NON_ASKING_MODES.has(mode.id));
  if (!asking) throw new Error(`${engineControls.engine} has no permission mode that asks before running tools`);
  return asking.id;
}

/** Remote hosts from `$OPENCHAMBER_DATA_DIR/vega-hosts.json`: `[{ id, label, url, token?, readRoots? }]`. Missing file = none. */
export async function readVegaHosts(dataDir) {
  let raw;
  try {
    raw = await fs.readFile(path.join(dataDir, 'vega-hosts.json'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // The parser quotes the text around the fault, which may be a token.
    throw new Error('vega-hosts.json is not valid JSON');
  }
  if (!Array.isArray(parsed)) throw new Error('vega-hosts.json must hold an array');
  return parsed.map((entry, index) => {
    const id = String(entry?.id ?? '').trim();
    const url = String(entry?.url ?? '').trim().replace(/\/+$/, '');
    if (!id || id === LOCAL_HOST_ID || !/^https?:\/\//.test(url)) {
      throw new Error(`vega-hosts.json entry ${index} needs an id other than "local" and an http(s) url`);
    }
    const host = { id, label: String(entry.label ?? id), url };
    if (entry.token) host.token = String(entry.token);
    if (Array.isArray(entry.readRoots)) host.readRoots = entry.readRoots.map(String).filter(Boolean);
    return host;
  });
}

const parseSseBlock = (block) => {
  const data = block
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trimStart())
    .join('\n');
  if (!data) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
};

const parseJson = (text) => {
  try {
    return { data: text ? JSON.parse(text) : null };
  } catch {
    return { isUnreadable: true };
  }
};

/**
 * OpenChamber servers Vega can give work to. Every host, this one included, is reached over its HTTP
 * API: the local host through loopback with the server's internal credential, remote hosts with their
 * bearer token. One code path means the local host is tested the same way a remote one is used.
 */
export function createHostRegistry({ hosts, fetchImpl = fetch, timers = globalThis, onConnect = () => {}, onReconnect = () => {}, onDisconnect = () => {}, speakerOf = () => ({}) }) {
  const entries = new Map(hosts.map((host) => [host.id, { ...host, online: false, listeners: new Set(), stream: null }]));

  const hostOf = (hostId) => {
    const host = entries.get(hostId);
    if (!host) throw new Error(`unknown host: ${hostId}`);
    return host;
  };

  const headersFor = (host, extra = {}) => {
    const headers = { ...host.headers, ...extra };
    if (host.token) headers.Authorization = `Bearer ${host.token}`;
    return headers;
  };

  const request = async (host, method, route, body) => {
    let response;
    try {
      response = await fetchImpl(`${host.url}${route}`, {
        method,
        headers: headersFor(host, body === undefined ? {} : { 'Content-Type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (error) {
      host.online = false;
      throw new Error(`${host.label} is unreachable: ${error.message}`);
    }
    const text = await response.text();
    const { data, isUnreadable } = parseJson(text);
    const isAway = isUnreadable === true && GATEWAY_STATUSES.has(response.status);
    host.online = !isAway;
    if (response.ok && !isUnreadable) return data;
    // The page itself is not repeated: it can be long, and it says nothing about the machine.
    const said = isUnreadable ? `HTTP ${response.status}${response.ok ? ', not JSON' : ''}` : (data?.error ?? data?.message ?? `HTTP ${response.status}`);
    const error = new Error(isAway ? `${host.label} is unreachable: ${said}` : `${host.label}: ${said}`);
    error.tag = data?._tag;
    error.status = response.status;
    throw error;
  };

  const openResponse = async (host, route, headers) => {
    let response;
    try {
      response = await fetchImpl(`${host.url}${route}`, { headers: headersFor(host, headers) });
    } catch (error) {
      host.online = false;
      throw new Error(`${host.label} is unreachable: ${error.message}`);
    }
    if (!GATEWAY_STATUSES.has(response.status)) host.online = true;
    return response;
  };

  const fetchRaw = async (host, route, headers) => {
    const response = await openResponse(host, route, headers);
    if (response.ok) return response;
    const text = await response.text();
    const message = parseJson(text).data?.error;
    throw new Error(`${host.label}: ${message ?? `HTTP ${response.status}`}`);
  };

  /** Told to the receiving agent: Vega on this machine passes on what the user said on `device`. */
  const originFor = (targetSessionId) => {
    const { device, sessionId } = speakerOf();
    const via = { app: 'vega', host: hostName() };
    // The brain of the chat; what goes to the brain itself has no other session behind it.
    if (sessionId && sessionId !== targetSessionId) via.sessionID = sessionId;
    return { device, via };
  };

  const execute = (hostId, action, input = {}) => {
    if (!ALLOWED_ACTIONS.has(action)) return Promise.reject(new Error(`action not allowed: ${action}`));
    const body = { action, input };
    if (action === 'session.send' || action === 'session.create') body.origin = originFor(input.sessionId);
    return request(hostOf(hostId), 'POST', '/api/openchamber/control', body);
  };

  const readSession = async (host, sessionId) =>
    (await request(host, 'GET', `/api/session/${encodeURIComponent(sessionId)}`)).data;

  const createSession = async (host, { directory, title, model, accountId, parentID }) => {
    const body = { location: { directory }, title };
    if (model) {
      const [providerID, ...id] = model.split('/');
      body.model = { providerID, id: id.join('/') };
    }
    if (accountId) body.accountId = accountId;
    if (parentID) body.parentID = parentID;
    return (await request(host, 'POST', '/api/session', body)).data;
  };

  const patchMode = async (host, sessionId, patch) => {
    await request(host, 'PATCH', `/api/session/${encodeURIComponent(sessionId)}`, patch);
    const confirmed = await readSession(host, sessionId);
    if (confirmed.permissionMode !== patch.permissionMode) {
      throw new Error(`Session ${sessionId} was created, but its permission mode stayed ${confirmed.permissionMode}`);
    }
    // A host that does not know the flag drops it without a word, and its brain would send mail unasked.
    if (patch.guarded && confirmed.guarded !== true) {
      throw new Error(`Session ${sessionId} was created, but its host cannot ask before a mail or a payment. Update OpenChamber there`);
    }
  };

  // Created over the session route, not the control action: only it takes a parent at creation, which the open
  // windows need to nest the session under it at once.
  const createRestrictedSession = async (hostId, { directory, title, model, accountId, parentID, noTools = false, effort }) => {
    const host = hostOf(hostId);
    const created = await createSession(host, { directory, title, model, accountId, parentID });
    const sessionId = created.id;
    const session = await readSession(host, sessionId);
    const controls = (await request(host, 'GET', '/api/engines/controls')).data.find((entry) => entry.engine === session.engine);
    if (!controls) throw new Error(`Session ${sessionId} was created, but its engine ${session.engine} is unknown`);
    const permissionMode = askingPermissionMode(controls);
    // Lean: Claude starts without the user's settings, hooks, skills and MCP servers, which cost seconds and
    // hundreds of thousands of tokens on every tool turn of a voice request. Jobs keep the built-in tools, which
    // ask under the mode above; Vega's own text-only sessions get none.
    await patchMode(host, sessionId, { permissionMode, lean: true, noTools: noTools || undefined, effort });
    return { sessionId, directory: created.directory ?? directory, permissionMode };
  };

  // A brain is an ordinary session: the user's settings, CLAUDE.md, hooks and MCP servers load; only the mode is set.
  const createBrainSession = async (hostId, { directory, title, model, accountId, parentID, permissionMode }) => {
    const host = hostOf(hostId);
    const created = await createSession(host, { directory, title, model, accountId, parentID });
    const sessionId = created.id;
    // Guarded: a mail, an invitation, a delete or a payment waits for the owner in every permission mode.
    await patchMode(host, sessionId, { permissionMode, guarded: true });
    return { sessionId, directory: created.directory ?? directory, permissionMode };
  };

  const startStream = (host) => {
    const stream = { controller: null, attempt: 0, stopped: false, timer: null, silenceTimer: null, connectedOnce: false };
    host.stream = stream;

    const scheduleReconnect = () => {
      if (stream.stopped) return;
      const delay = RECONNECT_DELAYS_MS[Math.min(stream.attempt, RECONNECT_DELAYS_MS.length - 1)];
      stream.attempt += 1;
      stream.timer = timers.setTimeout(connect, delay);
    };

    const giveUpAfter = (ms) => {
      const { controller } = stream;
      timers.clearTimeout(stream.silenceTimer);
      stream.silenceTimer = timers.setTimeout(() => controller.abort(), ms);
    };

    const connect = async () => {
      if (stream.stopped) return;
      stream.controller = new AbortController();
      let connected = false;
      let hasHeartbeat = false;
      giveUpAfter(CONNECT_MS);
      try {
        const response = await fetchImpl(`${host.url}/api/global/event`, {
          headers: headersFor(host, { Accept: 'text/event-stream' }),
          signal: stream.controller.signal,
        });
        timers.clearTimeout(stream.silenceTimer);
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        host.online = true;
        stream.attempt = 0;
        connected = true;
        onConnect(host.id);
        if (stream.connectedOnce) onReconnect(host.id);
        stream.connectedOnce = true;
        const decoder = new TextDecoder();
        let buffer = '';
        for await (const chunk of response.body) {
          const text = decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n');
          hasHeartbeat ||= /^:/m.test(text);
          if (hasHeartbeat) giveUpAfter(SILENT_MS);
          buffer += text;
          let boundary = buffer.indexOf('\n\n');
          while (boundary !== -1) {
            const event = parseSseBlock(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            if (event) for (const listener of host.listeners) listener(event);
            boundary = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Reconnect below; an abort from stop() ends the loop there.
      }
      timers.clearTimeout(stream.silenceTimer);
      // A request may have found the machine back before this stream did; its loss is news again.
      const isLost = connected || host.online;
      host.online = false;
      if (isLost && !stream.stopped) onDisconnect(host.id);
      scheduleReconnect();
    };

    void connect();
  };

  const stopStream = (host) => {
    const stream = host.stream;
    if (!stream) return;
    stream.stopped = true;
    timers.clearTimeout(stream.timer);
    timers.clearTimeout(stream.silenceTimer);
    stream.controller?.abort();
    host.stream = null;
  };

  return {
    list() {
      return [...entries.values()].map(({ id, label, online }) => ({ id, label, online }));
    },

    has(hostId) {
      return entries.has(hostId);
    },

    labelOf(hostId) {
      return hostOf(hostId).label;
    },

    readRootsOf(hostId) {
      return hostOf(hostId).readRoots ?? [];
    },

    /** A read-only GET of the host's API, answered as text. */
    async readText(hostId, route) {
      return (await fetchRaw(hostOf(hostId), route, {})).text();
    },

    /** A read-only GET answered as bytes, with the whole file's size when the host answered a byte range. */
    async readBytes(hostId, route, headers = {}) {
      const response = await fetchRaw(hostOf(hostId), route, headers);
      const total = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1];
      const body = Buffer.from(await response.arrayBuffer());
      return { body, size: total ? Number(total) : body.length };
    },

    /** A GET whose body the caller streams; any status is answered, only an unreachable host throws. */
    openRaw(hostId, route, headers = {}) {
      return openResponse(hostOf(hostId), route, headers);
    },

    /** A GET of the host's API, answered as parsed JSON. */
    getJson(hostId, route) {
      return request(hostOf(hostId), 'GET', route);
    },

    /** Whether the session still runs in a mode that asks before every tool. */
    async sessionAsks(hostId, sessionId) {
      const host = hostOf(hostId);
      const [session, { data: controls }] = await Promise.all([readSession(host, sessionId), request(host, 'GET', '/api/engines/controls')]);
      return asksBeforeTools(controls.find((entry) => entry.engine === session.engine), session.permissionMode);
    },

    /** An empty session that only holds Vega's sessions under it in the sidebar. */
    async createGroupSession(hostId, { directory, title }) {
      return (await createSession(hostOf(hostId), { directory, title })).id;
    },

    async sessionParent(hostId, sessionId) {
      return (await readSession(hostOf(hostId), sessionId)).parentID ?? null;
    },

    async sessionTitle(hostId, sessionId) {
      return (await readSession(hostOf(hostId), sessionId)).title ?? '';
    },

    setSessionParent(hostId, sessionId, parentID) {
      return request(hostOf(hostId), 'PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { parentID });
    },

    setSessionAccount(hostId, sessionId, accountId) {
      return request(hostOf(hostId), 'POST', `/api/session/${encodeURIComponent(sessionId)}/account`, { accountId });
    },

    /** A prompt under the id its writer gave it: the session refuses the same id a second time with a `ConflictError`. `device` is where the user wrote it. */
    promptSession(hostId, sessionId, { id, text, files, device }) {
      return request(hostOf(hostId), 'POST', `/api/session/${encodeURIComponent(sessionId)}/prompt`, { id, text, files, metadata: { openchamber: { origin: { device } } } });
    },

    readSession: (hostId, sessionId) => readSession(hostOf(hostId), sessionId),

    /** A session under the id the caller chose. The machine replaces a session of that id, so look for it first. */
    async openSession(hostId, session) {
      return (await request(hostOf(hostId), 'POST', '/api/session', session)).data;
    },

    /** A new worktree on a new branch from the repository's default one; the session's agent may name the branch better. */
    createWorktree(hostId, directory, name) {
      return request(hostOf(hostId), 'POST', `/api/git/worktrees?directory=${encodeURIComponent(directory)}`, { mode: 'new', worktreeName: name, branchName: name, generatedBranchName: name });
    },

    /** Model, effort and permission mode of a session; the machine refuses a value it does not know before it stores any. */
    patchSession(hostId, sessionId, patch) {
      return request(hostOf(hostId), 'PATCH', `/api/session/${encodeURIComponent(sessionId)}`, patch);
    },

    /** Unlike a patch, this may move the session to another engine. */
    setSessionModel(hostId, sessionId, model) {
      return request(hostOf(hostId), 'POST', `/api/session/${encodeURIComponent(sessionId)}/model`, { model });
    },

    /** The messages of a session that wait for its turn to end, kept by its own machine. */
    async readQueue(hostId, sessionId) {
      const { sessions = [] } = (await request(hostOf(hostId), 'GET', '/api/message-queue')) ?? {};
      const queue = sessions.find((entry) => entry.sessionId === sessionId);
      return { items: queue?.items ?? [], sendingId: queue?.sendingId ?? null };
    },
    queueMessage(hostId, sessionId, directory, item) {
      return request(hostOf(hostId), 'POST', `/api/message-queue/sessions/${encodeURIComponent(sessionId)}/items`, { directory, item });
    },
    unqueueMessage(hostId, sessionId, itemId) {
      return request(hostOf(hostId), 'DELETE', `/api/message-queue/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}`);
    },
    /** Ends the running turn and sends this message first. */
    sendQueuedNow(hostId, sessionId, itemId) {
      return request(hostOf(hostId), 'POST', `/api/message-queue/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}/force-send`, {});
    },

    beginAttachment(hostId, { name, mime, size }) {
      return request(hostOf(hostId), 'POST', '/api/attachments', { name, mime, size });
    },
    async putAttachment(hostId, id, offset, bytes) {
      const host = hostOf(hostId);
      let response;
      try {
        response = await fetchImpl(`${host.url}/api/attachments/${encodeURIComponent(id)}?offset=${offset}`, {
          method: 'PUT',
          headers: headersFor(host, { 'Content-Type': 'application/octet-stream' }),
          body: bytes,
        });
      } catch (error) {
        throw new Error(`${host.label} is unreachable: ${error.message}`);
      }
      const data = await response.json().catch(() => null);
      if (!response.ok) throw Object.assign(new Error(`${host.label}: ${data?.error ?? `HTTP ${response.status}`}`), { status: response.status });
      return data;
    },

    renameSession(hostId, sessionId, title) {
      return request(hostOf(hostId), 'PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { title });
    },

    /** Silences a session, or lets it be heard, for every window and phone that follows it. */
    setSessionNotify(hostId, sessionId, notify) {
      return request(hostOf(hostId), 'POST', `/api/openchamber/sessions/${encodeURIComponent(sessionId)}/metadata`, { patch: { openchamber: { notify } } });
    },

    async archiveSessions(hostId, ids) {
      const { failedIds = [] } = await request(hostOf(hostId), 'POST', '/api/openchamber/sessions/archive', { ids });
      if (failedIds.length > 0) throw new Error(`${failedIds.length} oturum arşivlenemedi`);
    },

    /** Gone for good; the caller has the owner's confirmation. */
    deleteSession(hostId, sessionId) {
      return request(hostOf(hostId), 'DELETE', `/api/session/${encodeURIComponent(sessionId)}`);
    },

    /** Stops the turn a session is running; the session stays usable. */
    interruptSession(hostId, sessionId) {
      return request(hostOf(hostId), 'POST', `/api/session/${encodeURIComponent(sessionId)}/interrupt`, {});
    },

    /** Writes OpenChamber's own settings. */
    putSettings(hostId, patch) {
      return request(hostOf(hostId), 'PUT', '/api/config/settings', patch);
    },

    execute,
    createRestrictedSession,
    createBrainSession,

    /** `device` is where the user answered on a card; without it Vega passes on what was said to it. */
    replyForm(hostId, sessionId, formId, answer, device) {
      const route = `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}/reply`;
      return request(hostOf(hostId), 'POST', route, { answer, origin: device ? { device } : originFor(sessionId) });
    },

    cancelForm(hostId, sessionId, formId) {
      return request(hostOf(hostId), 'DELETE', `/api/session/${encodeURIComponent(sessionId)}/form/${encodeURIComponent(formId)}`);
    },

    replyPermission(hostId, sessionId, requestId, decision) {
      const route = `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`;
      return request(hostOf(hostId), 'POST', route, { decision });
    },

    subscribe(hostId, listener) {
      const host = hostOf(hostId);
      host.listeners.add(listener);
      if (!host.stream) startStream(host);
      return () => {
        host.listeners.delete(listener);
        if (host.listeners.size === 0) stopStream(host);
      };
    },

    stop() {
      for (const host of entries.values()) {
        host.listeners.clear();
        stopStream(host);
      }
    },
  };
}

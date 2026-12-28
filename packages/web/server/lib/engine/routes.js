import { AccountError, EngineAccounts } from './accounts.js';
import { registerAccountRoutes } from './account-routes.js';
import path from 'node:path';
import express from 'express';
import { z } from 'zod';
import { ENTERPRISE_MODE_ERROR, isEnterpriseMode as readEnterpriseMode } from '../enterprise-mode.js';
import { LocalSessionStore } from './store.js';
import { ControlBridge } from './control-bridge.js';
import { StreamHub } from './stream-hub.js';
import { EngineSessionRuntime, executionEvent } from './session-runtime.js';
import { parsePromptOrigin, readPromptOrigin } from './prompt-origin.js';
import { createAgentProcessRegistry } from './agent-scope.js';
import { toPermissionRequest } from './permission-request.js';
import { formAnswerSchema } from './question-form.js';
import { ENGINE_ACTIONS } from './cli-installer.js';
import { AUTO_UPDATE_INTERVALS, createEngineAutoUpdater, nextCheckAt, readAutoUpdateEntry } from './auto-update.js';
import { createSessionSummary, streamSessionSummary } from './session-summary.js';
import { describeLocation, describeProjects, readVcs, requestDirectory } from './location.js';
import { historyQuerySchema, outlineHistory, readHistoryPage } from './wire-messages.js';
import { createLoginSessions } from './login-session.js';
import { createSessionTitler } from './session-title.js';
import { inheritPermissionMode } from './permission-tiers.js';
import { createAgentPermissionControl } from './agent-permission.js';
import { AttachmentError, createAttachmentStore } from './attachments.js';
import { registerAttachmentRoutes } from './attachment-routes.js';
import { createAutoResume } from './auto-resume.js';
import { createLimitFallback, readLimitFallbackState } from './limit-fallback.js';
import { resolveLimitReset } from './quota-limit.js';
import { registerSessionTransferRoutes } from './session-transfer-routes.js';
import { createManagedRemoteControl } from './claude/remote-control-service.js';
import { registerRemoteControlRoutes } from './claude/remote-control-routes.js';
import {
  carryPermissionMode,
  createEngineAvailability,
  defaultModelEffort,
  defaultModelInfo,
  listModelInfos,
  modelEfforts,
  toEngineControls,
  toEngineReadiness,
  toProviderInfo,
} from './catalog.js';

// HTTP routes for every registered engine. The singular `/api/session` family
// speaks the OpenCode 2.x wire shape the shared UI reads; the plural
// `/api/sessions` family returns stored records as they are.

/**
 * The session's model as an OpenCode 2.x `ModelRef`. Like an OpenCode
 * record, a model on its default effort carries no `variant` and any other
 * effort is the variant, so the composer shows the effort the session runs on.
 */
const wireModelRef = (session, adapter) => {
  const catalog = adapter.modelCatalog(session.cwd);
  const id = session.model || catalog.defaultModel;
  const model = catalog.models.find((candidate) => candidate.id === id);
  const effort = session.effort;
  const variant = model && effort && effort !== defaultModelEffort(adapter, model) && modelEfforts(adapter, model).includes(effort)
    ? effort
    : undefined;
  return variant ? { providerID: adapter.providerID, id, variant } : { providerID: adapter.providerID, id };
};

const formatWireSession = (session, adapter) => {
  const cwd = session.cwd || process.cwd();
  return {
    ...session,
    engine: adapter.id,
    directory: cwd,
    location: { directory: cwd },
    projectID: session.projectID || 'default',
    agent: adapter.id,
    model: wireModelRef(session, adapter),
    time: {
      created: session.createdAt || Date.now(),
      updated: session.updatedAt || Date.now(),
      // The store keeps a flag only. Without a time here clients list the
      // session as active again after their next load.
      archived: session.archived ? session.updatedAt || Date.now() : undefined,
    },
    tokens: session.tokens || { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: session.cost || 0,
  };
};

const describeCompatibility = (status) => (status.installed
  ? {
    state: 'compatible',
    version: status.version,
    installation: 'external',
    binary: status.command,
    canInstall: true,
  }
  : {
    state: 'incompatible',
    version: null,
    installation: 'external',
    binary: null,
    canInstall: status.canInstall,
  });

const describeEngine = async (adapter, force = false, autoUpdate = { enabled: false, interval: 'daily', lastCheckAt: null, nextCheckAt: null, lastRun: null }) => {
  const status = await adapter.installer.getStatus(force);
  return {
    status: 'ok',
    engine: adapter.id,
    displayName: adapter.displayName,
    providerID: adapter.providerID,
    installed: status.installed,
    version: status.version,
    rawVersion: status.rawVersion,
    command: status.command,
    installSource: status.installSource ?? 'unknown',
    actions: { install: false, update: false, uninstall: false, reinstall: false, doctor: false, ...status.actions },
    commands: {
      install: null,
      update: null,
      uninstall: null,
      reinstall: null,
      doctor: null,
      ...status.commands,
      login: adapter.auth.loginCommand ?? null,
      logout: adapter.auth.logoutCommand ?? null,
    },
    packageManager: status.packageManager,
    packageManagerCommand: status.packageManagerCommand,
    canInstall: status.canInstall,
    installCommand: status.installCommand,
    latestVersion: status.latestVersion ?? null,
    updateAvailable: status.updateAvailable ?? false,
    autoUpdate,
    state: status.state,
    action: status.action ?? null,
    lastError: status.lastError,
    detection: status.detection,
  };
};

const streamInstall = async (adapter, req, res) => {
  const { installer } = adapter;
  const status = await installer.getStatus();
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  sendEvent('status', status);
  for (const log of installer.getLogs()) {
    sendEvent('log', log);
  }

  const onLog = (entry) => sendEvent('log', entry);
  const onStatus = (entry) => sendEvent('status', entry);
  installer.on('log', onLog);
  installer.on('status', onStatus);
  req.on('close', () => {
    installer.off('log', onLog);
    installer.off('status', onStatus);
  });
};

const startAction = async (adapter, action, body, res, onSettled) => {
  if (!ENGINE_ACTIONS.includes(action)) {
    return res.status(404).json({ error: `Unknown action: ${action}` });
  }
  const status = await adapter.installer.getStatus(true);
  if (status.state === 'installing') {
    return res.status(409).json({ error: `${adapter.displayName} is busy with ${status.action ?? 'another action'}`, action: status.action ?? null });
  }
  if (!status.actions?.[action]) {
    return res.status(400).json({
      error: `${adapter.displayName} cannot ${action} from OpenChamber`,
      command: status.commands?.[action] ?? (action === 'install' ? status.installCommand ?? null : null),
    });
  }
  adapter.installer.runAction(action, { removeConfig: body?.removeConfig === true })
    .catch((err) => {
      console.error(`[engine:${adapter.id}] Background ${action} error:`, err.message);
    })
    .finally(onSettled);
  return res.status(202).json({ status: 'running', action, message: `${adapter.displayName} ${action} started` });
};

// An engine whose CLI cannot sign out from a server throws the step the user takes instead.
// An action that returns a promise, such as a sign-out that runs the CLI, is answered once it settles.
const runAuthAction = async (res, action, message) => {
  try {
    await action();
    res.json({ success: true, message });
  } catch (err) {
    res.status(501).json({ error: err.message });
  }
};

const loginInputSchema = z.object({ text: z.string().trim().min(1).max(4096) });

// A refused value on a wire route, in OpenCode's 400 shape; `error` stays for
// clients that read the plural routes' shape.
const accountIdSchema = z.string().min(1);
const sessionIdHeaderSchema = z.string().regex(/^[\w-]{1,128}$/);
const accountHeaderSchema = z.string().regex(/^[a-z][\w-]*:[\w-]{1,128}$/);

const invalidRequest = ({ error, field }) => ({ _tag: 'InvalidRequestError', message: error, field, error });

// The id the UI mints for a prompt (`ascendingId`); the user message keeps it,
// so the UI's optimistic copy of the prompt reconciles in place.
const promptIdSchema = z.string().regex(/^msg_[0-9A-Za-z]{1,64}$/).nullish();

const MAX_PROMPT_FILES = 20;
const promptFilesSchema = z.array(z.object({ uri: z.string().min(1), name: z.string().optional() })).max(MAX_PROMPT_FILES);

const generateBodySchema = z.object({
  prompt: z.string().trim().min(1),
  model: z.object({ providerID: z.string(), id: z.string() }).optional(),
});

/**
 * The model, effort and permission mode a create or PATCH body sets, checked
 * against what the engine accepts now, as `{ values }` with only the fields
 * the body set, or `{ error, field }` for a value the engine does not know,
 * so nothing is stored. `currentModel` is the session's model id when the
 * body names none. An effort for a model that offers none is left out: the
 * CLI has nothing to apply it to.
 */
const readSessionSettings = ({ model, effort, permissionMode }, adapter, currentModel, directory) => {
  const values = {};
  const { models } = adapter.modelCatalog(directory);
  if (model !== undefined) {
    if (!models.some((candidate) => candidate.id === model)) {
      return { error: `Unknown model for ${adapter.displayName}: ${String(model)}`, field: 'model' };
    }
    values.model = model;
  }
  const modelInfo = models.find((candidate) => candidate.id === (values.model ?? currentModel));
  const efforts = modelInfo ? modelEfforts(adapter, modelInfo) : [];
  if (effort !== undefined && efforts.length > 0) {
    if (!efforts.includes(effort)) {
      return { error: `Unknown effort for ${adapter.displayName}: ${String(effort)}`, field: 'effort' };
    }
    values.effort = effort;
  }
  if (permissionMode !== undefined) {
    if (!adapter.permissionModes.includes(permissionMode)) {
      return { error: `Unknown permission mode for ${adapter.displayName}: ${String(permissionMode)}`, field: 'permissionMode' };
    }
    values.permissionMode = permissionMode;
  }
  return { values };
};

/**
 * Resolves the prompt options against what the session's engine accepts now,
 * read once from its model catalog. Returns an error string for a value the
 * engine does not know, or an effort the model does not offer.
 */
const resolveTurnOptions = (body, session, adapter) => {
  const catalog = adapter.modelCatalog(session.cwd);
  const modelId = body.model?.id || body.model || session.model || catalog.defaultModel;
  const effort = body.effort || session.effort || adapter.defaultEffort;
  const permissionMode = body.permissionMode || session.permissionMode || adapter.defaultPermissionMode;

  const model = catalog.models.find((candidate) => candidate.id === modelId);
  if (!model && modelId !== session.model) {
    return { error: `Unknown model for ${adapter.displayName}: ${String(modelId)}` };
  }
  // A model that offers no effort, such as Antigravity's `default`, ignores it.
  const efforts = model ? modelEfforts(adapter, model) : [];
  if (effort && efforts.length > 0 && !efforts.includes(effort)) {
    return { error: `Unknown effort for ${adapter.displayName} ${modelId}: ${effort}` };
  }
  if (!adapter.permissionModes.includes(permissionMode)) {
    return { error: `Unknown permission mode for ${adapter.displayName}: ${permissionMode}` };
  }
  return { model: modelId, effort, permissionMode };
};

export const registerEngineRoutes = (app, { registry, ...dependencies }) => {
  const store = dependencies.store || new LocalSessionStore();
  const accounts = dependencies.accounts ?? new EngineAccounts({ root: path.dirname(store.storagePath) });
  const controlBridge = dependencies.controlBridge || new ControlBridge();
  const streamHub = dependencies.streamHub || new StreamHub();
  const isEnterpriseMode = dependencies.isEnterpriseMode || readEnterpriseMode;
  const refreshModels = async (adapter) => {
    try {
      await adapter.refreshModelCatalog?.();
    } catch (error) {
      console.warn(`[engine:${adapter.id}] Could not refresh the model list: ${error?.message ?? error}`);
    }
  };
  const availability = createEngineAvailability({ onStateChange: refreshModels });
  const loginSessions = createLoginSessions({
    ...dependencies.login,
    onSettled: (adapter) => {
      availability.invalidate(adapter);
      void refreshModels(adapter);
      streamHub.broadcast('global', { type: 'model.updated', created: Date.now(), data: { engine: adapter.id } });
    },
  });
  // Optional: without it, engine processes run without OpenChamber's tools.
  const toolServer = dependencies.toolServer ?? null;
  const runtime = new EngineSessionRuntime({
    store,
    accounts,
    streamHub,
    controlBridge,
    toolServer,
    backgroundSettleMs: dependencies.backgroundSettleMs,
    processes: dependencies.agentProcesses
      ?? createAgentProcessRegistry({ file: path.join(path.dirname(store.storagePath), 'agent-processes.json') }),
  });
  const attachments = dependencies.attachments
    ?? createAttachmentStore({ root: path.join(path.dirname(store.storagePath), 'attachments') });
  // The managed Chats folders, so the session summary can mark chats.
  const summary = createSessionSummary({
    store,
    registry,
    runtime,
    controlBridge,
    chatRoots: dependencies.chatRoots ?? [],
    readSettings: dependencies.readSettings,
  });
  const defaultEngine = registry.getDefault();
  const autoUpdateSetting = dependencies.autoUpdateSetting ?? null;
  const autoUpdater = autoUpdateSetting
    ? createEngineAutoUpdater({ registry, store: autoUpdateSetting, isEngineBusy: (engineId) => runtime.hasRunningTurn(engineId) })
    : null;
  autoUpdater?.start();
  const describe = async (adapter, force = false) => {
    const entry = readAutoUpdateEntry(await autoUpdateSetting?.read(), adapter.id);
    return describeEngine(adapter, force, { ...entry, nextCheckAt: nextCheckAt(entry, Date.now()), lastRun: autoUpdater?.describe(adapter.id) ?? null });
  };
  const generateText = dependencies.generateText ?? null;
  const fileFinder = dependencies.fileFinder ?? null;
  const announceTitle = (sessionId, title) => {
    streamHub.broadcast(sessionId, { type: 'session.renamed', created: Date.now(), data: { sessionID: sessionId, title } });
  };
  // Clients read the archive time from `created`, so it is the time the session list serves.
  const announceArchive = ({ id, archived, updatedAt }) => {
    streamHub.broadcast(id, { type: archived ? 'session.archived' : 'session.unarchived', created: updatedAt, data: { sessionID: id } });
  };
  // `session.metadata.updated` replaces the record's metadata in every client.
  const announceMetadata = (sessionId, metadata) => {
    streamHub.broadcast(sessionId, { type: 'session.metadata.updated', created: Date.now(), data: { sessionID: sessionId, metadata } });
    summary.publish(sessionId);
  };
  // The composer's choices. An open window follows a change made in another one.
  const announceSettings = (session, adapter) => {
    streamHub.broadcast(session.id, {
      type: 'session.settings.updated',
      created: Date.now(),
      data: {
        sessionID: session.id,
        engine: adapter.id,
        model: wireModelRef(session, adapter),
        permissionMode: session.permissionMode,
      },
    });
  };
  const titler = generateText ? createSessionTitler({
    store,
    generateText,
    onTitle: (sessionId, title) => {
      announceTitle(sessionId, title);
      summary.publish(sessionId);
    },
  }) : null;
  for (const adapter of registry.list()) {
    adapter.onModelCatalogChange?.(() => {
      streamHub.broadcast('global', { type: 'model.updated', created: Date.now(), data: { engine: adapter.id } });
    });
  }
  const unsubscribeAccountCatalog = accounts.subscribeCatalogChange((engine) => {
    streamHub.broadcast('global', { type: 'model.updated', created: Date.now(), data: { engine } });
  });

  app.use('/api', (req, res, next) => {
    if (req.body !== undefined) return next();
    express.json({ limit: '50mb' })(req, res, next);
  });

  // Enterprise mode keeps conversations with the providers the administrator
  // set up, so signing in to one through this server is refused. Signing out
  // still works.
  const startLogin = async (adapter, res) => {
    if (isEnterpriseMode()) {
      return res.status(403).json({ error: ENTERPRISE_MODE_ERROR, code: 'enterprise_mode' });
    }
    if (!adapter.auth.loginProcess) {
      const error = adapter.auth.loginCommand
        ? `Run \`${adapter.auth.loginCommand}\` in a terminal on the server to sign in to ${adapter.displayName}.`
        : `${adapter.displayName} cannot sign in from OpenChamber.`;
      return res.status(501).json({ error });
    }
    return res.json(await loginSessions.start(adapter));
  };

  const accountChanged = (engine) => {
    availability.invalidate(accounts.adapter(registry.get(engine), undefined));
    streamHub.broadcast('global', { type: 'model.updated', created: Date.now(), data: { engine } });
  };
  registerAccountRoutes(app, { registry, accounts, runtime, loginSessions, startLogin, runAuthAction, accountChanged });
  const remoteControl = registry.get('claude')
    ? dependencies.remoteControl ?? createManagedRemoteControl({ dataDir: path.dirname(store.storagePath), accounts, readSettings: dependencies.readSettings })
    : null;
  if (remoteControl) {
    registerRemoteControlRoutes(app, { remoteControl, accounts });
    void remoteControl.start().catch((error) => console.warn(`[remote-control] Could not start: ${error?.message ?? error}`));
  }

  const serialSession = (handler) => (req, res) => runtime.runSessionOperation(req.params.id, () => handler(req, res));

  const withEngine = (handler) => (req, res) => {
    const adapter = registry.get(req.params.engine);
    if (!adapter) return res.status(404).json({ error: `Unknown engine: ${req.params.engine}` });
    return handler(adapter, req, res);
  };

  const withOfferedPermissionMode = async (session, adapter) => {
    if (!session.permissionMode || adapter.permissionModes.includes(session.permissionMode)) return session;
    await adapter.startPermissionModeProbe?.();
    if (adapter.permissionModes.includes(session.permissionMode)) return session;
    return store.updateSession(session.id, { permissionMode: adapter.defaultPermissionMode });
  };

  // A session runs on the account it is bound to, never on the host default.
  // One whose account is gone still loads, so its history stays readable;
  // `accountError` makes `prepareTurn` refuse its next turn.
  const bindSessionAdapter = (registered, session) => {
    try { return { adapter: accounts.adapter(registered, session.accountId ?? 'default') }; }
    catch (error) {
      if (!(error instanceof AccountError)) throw error;
      return { adapter: registered, accountError: error };
    }
  };

  const loadStoredSession = async (session) => {
    const registered = registry.forSession(session);
    if (!registered) return null;
    const bound = bindSessionAdapter(registered, session);
    return { ...bound, session: await withOfferedPermissionMode(session, bound.adapter) };
  };

  const loadSession = async (req, res) => {
    const session = await store.getSession(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return null;
    }
    const loaded = await loadStoredSession(session);
    if (!loaded) res.status(409).json({ error: `Session engine is not available: ${session.engine}` });
    return loaded;
  };

  // A session runs on its account on its own engine and, on another engine,
  // on the account it last used there; with neither, on the host default.
  const sessionAccountFor = (session, engineId) => (session.engine === engineId
    ? session.accountId ?? 'default'
    : session.engineAccounts?.[engineId]);

  // A request made for a session (text drawn from it, its composer's catalog)
  // runs on that session's account; one naming an account for this engine
  // uses it; any other uses the host default.
  // A session bound to a named account reaches another engine only through an
  // account it used there: that engine's host default is not its identity.
  const sessionReaches = (session, engineId) => session.engine === engineId
    || (session.accountId ?? 'default') === 'default'
    || Boolean(session.engineAccounts?.[engineId]);

  const requestAdapter = (adapter, req) => {
    if (req?.boundScope && !sessionReaches(req.boundScope, adapter.id)) {
      throw new AccountError(`This chat runs on a named ${registry.forSession(req.boundScope)?.displayName ?? req.boundScope.engine} account and has no ${adapter.displayName} account. Use a model of its own engine.`, 409);
    }
    if (req?.boundScope) return accounts.adapter(adapter, sessionAccountFor(req.boundScope, adapter.id));
    const named = req?.query?.engine === adapter.id ? accountIdSchema.safeParse(req.query.accountId) : null;
    return accounts.adapter(adapter, named?.success ? named.data : undefined);
  };
  app.use(['/api/model', '/api/provider', '/api/engines/readiness', '/api/experimental/generate'], async (req, res, next) => {
    // A request that names a session or an account it cannot be matched to is
    // refused: it must never run on the host default in their place.
    const sessionHeader = req.get('x-openchamber-session-id');
    if (sessionHeader !== undefined) {
      const sessionId = sessionIdHeaderSchema.safeParse(sessionHeader);
      if (!sessionId.success) return res.status(400).json(invalidRequest({ error: 'x-openchamber-session-id is not a session id', field: 'x-openchamber-session-id' }));
      req.boundScope = await store.getSession(sessionId.data);
      if (!req.boundScope) return res.status(404).json({ _tag: 'NotFoundError', message: `Session not found: ${sessionId.data}`, error: `Session not found: ${sessionId.data}` });
    }
    const accountHeader = req.get('x-openchamber-account');
    if (accountHeader !== undefined) {
      const account = accountHeaderSchema.safeParse(accountHeader);
      const [engine, accountId] = account.success ? account.data.split(':') : [];
      if (!registry.get(engine)) return res.status(400).json(invalidRequest({ error: 'x-openchamber-account must be engine:accountId for a known engine', field: 'x-openchamber-account' }));
      // A draft's picked account binds the request the way a session does.
      req.boundScope = { engine, accountId };
    }
    next();
  });
  const answerAccountErrors = (handler) => async (req, res) => {
    try { return await handler(req, res); }
    catch (error) {
      if (!(error instanceof AccountError)) throw error;
      return res.status(error.status).json({ _tag: error.status === 404 ? 'NotFoundError' : 'InvalidRequestError', message: error.message, error: error.message });
    }
  };
  const requestEngines = (req) => registry.list().filter((adapter) => !req?.boundScope || sessionReaches(req.boundScope, adapter.id));
  const requestRegistry = (req) => ({
    list: () => requestEngines(req).map((adapter) => requestAdapter(adapter, req)),
    getDefault: () => requestAdapter(req?.boundScope ? registry.forSession(req.boundScope) : defaultEngine, req),
  });

  // Engines
  app.get('/api/engines', async (req, res) => {
    res.json({ data: await Promise.all(registry.list().map((adapter) => describe(adapter))), default: defaultEngine.id });
  });
  // What the model picker greys out: each engine's state from the same checks
  // as `/api/provider`, and the command that fixes one that cannot run. It
  // never waits for a CLI. In enterprise mode a signed-out engine comes
  // without its sign-in command; the mode is read at each request.
  app.get('/api/engines/readiness', answerAccountErrors((req, res) => {
    const enterpriseMode = isEnterpriseMode();
    res.json({ data: requestEngines(req).map((adapter) => toEngineReadiness(requestAdapter(adapter, req), availability.read(requestAdapter(adapter, req)), { enterpriseMode, directory: directoryOf(req) })) });
  }));
  // What the composer offers for each engine's sessions: its permission modes
  // and default effort. Built from the adapters alone; it never runs a CLI.
  app.get('/api/engines/controls', (req, res) => {
    res.json({ data: registry.list().map(toEngineControls), default: defaultEngine.id });
  });
  app.get('/api/engines/:engine/status', withEngine(async (adapter, req, res) => {
    res.json(await describe(adapter, req.query.refresh === 'true'));
  }));
  app.put('/api/engines/:engine/auto-update', withEngine(async (adapter, req, res) => {
    if (!autoUpdateSetting) return res.status(501).json({ error: 'Auto update is not available on this server' });
    const { enabled, interval } = req.body ?? {};
    if (enabled !== undefined && typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be a boolean' });
    if (interval !== undefined && !Object.hasOwn(AUTO_UPDATE_INTERVALS, interval)) return res.status(400).json({ error: `interval must be one of ${Object.keys(AUTO_UPDATE_INTERVALS).join(', ')}` });
    const stored = await autoUpdateSetting.read();
    const entry = readAutoUpdateEntry(stored, adapter.id);
    await autoUpdateSetting.save({ ...stored, [adapter.id]: { ...entry, ...(enabled === undefined ? {} : { enabled }), ...(interval === undefined ? {} : { interval }) } });
    if (enabled) autoUpdater.nudge();
    return res.json(await describe(adapter));
  }));
  const startEngineAction = (adapter, action, body, res) => startAction(adapter, action, body, res, () => {
    availability.invalidate(adapter);
    void refreshModels(adapter);
  });
  app.post('/api/engines/:engine/actions/:action', withEngine((adapter, req, res) => startEngineAction(adapter, req.params.action, req.body, res)));
  app.post('/api/engines/:engine/install', withEngine((adapter, req, res) => startEngineAction(adapter, 'install', {}, res)));
  app.get('/api/engines/:engine/install/stream', withEngine((adapter, req, res) => streamInstall(adapter, req, res)));
  app.get('/api/engines/:engine/auth/status', withEngine(async (adapter, req, res) => {
    res.json(await accounts.adapter(adapter, undefined).auth.status());
  }));
  app.post('/api/engines/:engine/auth/login', withEngine((adapter, req, res) => startLogin(accounts.adapter(adapter, undefined), res)));
  app.get('/api/engines/:engine/auth/login', withEngine((adapter, req, res) => res.json(loginSessions.get(accounts.adapter(adapter, undefined)))));
  app.delete('/api/engines/:engine/auth/login', withEngine(async (adapter, req, res) => res.json(await loginSessions.cancel(accounts.adapter(adapter, undefined)))));
  app.post('/api/engines/:engine/auth/login/input', withEngine((adapter, req, res) => {
    const parsed = loginInputSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Send the code as non-empty text' });
    const session = loginSessions.input(accounts.adapter(adapter, undefined), parsed.data.text);
    if (!session) return res.status(409).json({ error: `No ${adapter.displayName} sign-in is running` });
    return res.json(session);
  }));
  app.post('/api/engines/:engine/auth/logout', withEngine((adapter, req, res) => {
    const profile = accounts.adapter(adapter, undefined);
    runAuthAction(res, () => profile.auth.logout(), 'Logged out').finally(() => {
      availability.invalidate(profile);
      void refreshModels(profile);
      accountChanged(adapter.id);
    });
  }));
  const describeModels = (adapter) => {
    const { models, defaultModel } = adapter.modelCatalog();
    return { engine: adapter.id, providerID: adapter.providerID, accountId: adapter.accountId ?? 'default', models, defaultModel };
  };
  const refreshModelList = async (adapter) => {
    try {
      await adapter.refreshModelCatalog?.();
      return { ...describeModels(adapter), error: null };
    } catch (error) {
      return { ...describeModels(adapter), error: error?.message ?? String(error) };
    }
  };
  app.post('/api/engines/models/refresh', async (req, res) => {
    res.json({ data: await Promise.all(registry.list().map((adapter) => refreshModelList(requestAdapter(adapter)))) });
  });
  app.post('/api/engines/:engine/models/refresh', withEngine(async (adapter, req, res) => {
    const result = await refreshModelList(requestAdapter(adapter, req));
    res.status(result.error ? 502 : 200).json(result);
  }));

  // Default-engine routes the current UI and desktop shell still call.
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', engine: defaultEngine.id, engines: registry.list().map((a) => a.id) });
  });
  app.get('/api/engine/status', async (req, res) => res.json(await describe(defaultEngine)));
  app.post('/api/engine/install', (req, res) => startEngineAction(defaultEngine, 'install', {}, res));
  app.get('/api/engine/install/stream', (req, res) => streamInstall(defaultEngine, req, res));
  app.get('/api/codecli/compatibility', async (req, res) => {
    const force = req.query.refresh === 'true' || req.query.force === 'true';
    const statuses = await Promise.all(registry.list().map(async (adapter) => ({ adapter, status: await adapter.installer.getStatus(force) })));
    const chosen = statuses.find(({ status }) => status.installed) ?? statuses.find(({ adapter }) => adapter === defaultEngine);
    res.json(describeCompatibility(chosen.status));
  });
  app.post('/api/codecli/install', async (req, res) => {
    try {
      const result = await defaultEngine.installer.install();
      res.json({ success: true, version: result.version });
    } catch (err) {
      res.status(500).json({ error: err.message || `${defaultEngine.displayName} installation failed` });
    }
  });
  app.get('/api/auth/status', async (req, res) => {
    try {
      res.json(await accounts.adapter(defaultEngine, undefined).auth.status());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post('/api/auth/login', (req, res) => startLogin(accounts.adapter(defaultEngine, undefined), res));
  app.post('/api/auth/logout', (req, res) => {
    const profile = accounts.adapter(defaultEngine, undefined);
    runAuthAction(res, () => profile.auth.logout(), 'Logged out').finally(() => {
      availability.invalidate(profile);
      void refreshModels(profile);
      accountChanged(profile.id);
    });
  });

  app.post('/api/config/reload', (req, res) => {
    res.json({ success: true });
  });
  app.get('/api/info', async (req, res) => {
    res.json({ version: (await defaultEngine.installer.getStatus()).version, engine: defaultEngine.id, urls: {}, paths: {} });
  });

  // Catalog routes for UI bootstrap
  // OpenCode 2.x answers `/api/config` with a bare list of config entries, not
  // a `data` envelope; the client folds the list, and every directory's
  // bootstrap fails when it cannot. The model is a `provider/model` reference.
  app.get('/api/config', (req, res) => {
    res.json([{
      type: 'document',
      info: { model: `${defaultEngine.providerID}/${requestAdapter(defaultEngine).modelCatalog().defaultModel}` },
    }]);
  });
  // The model picker reads every engine's models, the default engine's default
  // model and one provider per engine, built in catalog.js. No engine's catalog
  // depends on the directory, so it only travels back in `location`.
  const directoryOf = (req) => requestDirectory(req, process.cwd()).replace(/\\/g, '/');
  app.get('/api/model', answerAccountErrors(async (req, res) => {
    const directory = directoryOf(req);
    const selected = requestRegistry(req);
    const results = await Promise.allSettled(selected.list().map((adapter) => adapter.ensureModelCatalog?.(directory)));
    const catalogErrors = requestEngines(req).flatMap((adapter, index) => results[index].status === 'rejected' ? [{ engine: adapter.id, message: results[index].reason instanceof AccountError ? results[index].reason.message : 'Model discovery failed.' }] : []);
    res.json({ location: { directory }, data: listModelInfos(selected, directory), ...(catalogErrors.length ? { catalogErrors } : {}) });
  }));
  app.get('/api/model/default', answerAccountErrors((req, res) => {
    res.json({ location: { directory: directoryOf(req) }, data: defaultModelInfo(requestRegistry(req)) });
  }));
  const respondWithGeneration = async (res, { adapter, model, prompt }) => {
    if (!generateText) return res.status(503).json({ _tag: 'ServiceUnavailableError', message: 'One-off prompts are not available on this server' });
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      const text = await accounts.use(adapter, async () => {
        await adapter.ensureModelCatalog?.();
        if (model && !adapter.modelCatalog().models.some((candidate) => candidate.id === model)) throw new AccountError(`The active account does not offer model ${model}. Choose an available model.`);
        if ((await adapter.auth.status())?.loggedIn !== true) throw new AccountError(`Sign in to the active ${adapter.displayName} account before generating text.`, 409);
        return generateText({ adapter, model, prompt, signal: controller.signal, accountId: adapter.accountId ?? 'default', env: adapter.accountEnvironment?.() });
      });
      res.json({ data: { text } });
    } catch (err) {
      if (!res.headersSent) res.status(err instanceof AccountError ? err.status : 503).json({ _tag: err instanceof AccountError ? 'InvalidRequestError' : 'ServiceUnavailableError', message: err.message });
    }
  };
  app.post('/api/experimental/generate', answerAccountErrors(async (req, res) => {
    const body = generateBodySchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ _tag: 'InvalidRequestError', message: z.prettifyError(body.error) });
    const { prompt, model } = body.data;
    const baseAdapter = model ? registry.forProvider(model.providerID) : defaultEngine;
    const adapter = baseAdapter ? requestAdapter(baseAdapter, req) : null;
    if (!adapter) return res.status(400).json({ _tag: 'InvalidRequestError', message: `No engine serves ${model.providerID}`, field: 'model' });
    await adapter.ensureModelCatalog?.();
    if (model && !adapter.modelCatalog().models.some((candidate) => candidate.id === model.id)) {
      return res.status(400).json({ _tag: 'InvalidRequestError', message: `Unknown model for ${adapter.displayName}: ${model.id}`, field: 'model' });
    }
    return respondWithGeneration(res, { adapter, model: model?.id, prompt });
  }));
  app.post('/api/session/:id/generate', async (req, res) => {
    const prompt = req.body?.prompt;
    if (typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json(invalidRequest({ error: 'A prompt is required', field: 'prompt' }));
    }
    const loaded = await loadSession(req, res);
    if (!loaded) return;
    if (loaded.accountError) return res.status(409).json({ _tag: 'InvalidRequestError', message: loaded.accountError.message });
    return respondWithGeneration(res, { adapter: loaded.adapter, model: loaded.session.model, prompt });
  });
  app.get('/api/provider', (req, res) => {
    res.json({
      location: { directory: directoryOf(req) },
      data: requestEngines(req).map((registered) => { const adapter = requestAdapter(registered, req); return toProviderInfo(adapter, availability.read(adapter).state === 'ready'); }),
    });
  });

  app.get('/api/integration', (req, res) => {
    res.json({ location: { directory: directoryOf(req) }, data: [] });
  });

  // MCP. Each CLI loads the MCP servers of its own configuration, and
  // OpenChamber adds only its tool server to each engine process. The list
  // names that server. The routes that would change servers answer 400 with
  // a message the UI shows, because the client keeps the body only of a
  // status the route declares.
  const isToolServer = (server) => Boolean(toolServer?.name) && server === toolServer.name;
  const unsupportedMcpChange = (res, server) => res.status(400).json({
    _tag: 'InvalidRequestError',
    message: isToolServer(server)
      ? 'OpenChamber\'s tools stay connected to every engine chat. Turn single tools off in Settings, under OpenChamber Tools.'
      : 'OpenChamber does not manage MCP servers for engine chats. Each CLI loads the MCP servers in its own configuration.',
  });
  app.get('/api/mcp', (req, res) => {
    res.json({
      location: { directory: directoryOf(req) },
      data: toolServer?.name ? [{ name: toolServer.name, status: { status: 'connected' } }] : [],
    });
  });
  // Connecting the tool server, which is already connected, changes nothing.
  app.post('/api/experimental/mcp/:server/connect', (req, res) => (
    isToolServer(req.params.server) ? res.status(204).end() : unsupportedMcpChange(res, req.params.server)
  ));
  app.post('/api/experimental/mcp/:server/disconnect', (req, res) => unsupportedMcpChange(res, req.params.server));
  app.put('/api/experimental/mcp/:server', (req, res) => unsupportedMcpChange(res, req.params.server));
  app.delete('/api/experimental/mcp/:server', (req, res) => unsupportedMcpChange(res, req.params.server));

  app.get('/api/agent', (req, res) => {
    res.json({
      data: registry.list().map((adapter) => ({
        id: adapter.id,
        name: adapter.displayName,
        description: `${adapter.displayName} CLI`,
        mode: 'primary',
        ...(adapter.modelCatalog(directoryOf(req)).defaultModel ? { model: { providerID: adapter.providerID, id: adapter.modelCatalog(directoryOf(req)).defaultModel } } : {}),
      })),
    });
  });
  for (const emptyList of ['/api/skill', '/api/command', '/api/permission/saved', '/api/reference']) {
    app.get(emptyList, (req, res) => res.json({ data: [] }));
  }
  app.get('/api/experimental/session/stats', (req, res) => {
    res.json({ data: {} });
  });

  // Location-scoped reads the UI bootstrap makes for every project directory
  app.get('/api/location', (req, res) => {
    res.json(describeLocation(directoryOf(req)));
  });
  app.get('/api/project', async (req, res) => {
    try {
      res.json(describeProjects(await store.listSessions()));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.get('/api/vcs', async (req, res) => {
    const directory = directoryOf(req);
    res.json({ location: { directory }, data: await readVcs(directory) });
  });
  app.get('/api/form', async (req, res) => {
    try {
      const directory = directoryOf(req);
      const sessions = await store.listSessions({ cwd: directory });
      const ids = new Set(sessions.map((session) => session.id));
      res.json({ location: { directory }, data: [...controlBridge.getPendingQuestions().filter((form) => ids.has(form.sessionID)), ...runtime.getPendingForms(undefined, directory)] });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.get('/api/fs/find', async (req, res) => {
    if (!fileFinder) return res.status(503).json({ _tag: 'ServiceUnavailableError', message: 'File search is not available on this server' });
    const directory = directoryOf(req);
    const type = req.query.type === 'file' || req.query.type === 'directory' ? req.query.type : undefined;
    try {
      const data = await fileFinder.find(directory, {
        query: typeof req.query.query === 'string' ? req.query.query : '',
        type,
        limit: Number.parseInt(String(req.query.limit), 10),
      });
      res.json({ location: { directory }, data });
    } catch (err) {
      res.status(503).json({ _tag: 'ServiceUnavailableError', message: err.message });
    }
  });
  app.get('/api/session/:id/form', (req, res) => res.json({ data: runtime.getPendingForms(req.params.id) }));
  app.get('/api/session/:id/form/:formID', (req, res) => {
    const form = runtime.getPendingForms(req.params.id).find((item) => item.id === req.params.formID);
    if (!form) return res.status(404).json({ error: 'Pending form not found.' });
    res.json({ data: { ...form, state: { status: 'pending' } } });
  });
  const answerSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]));
  const replyForm = async (req, res, next, cancelled) => {
    if (!runtime.getPendingForms(req.params.id).some((form) => form.id === req.params.formID)) return next();
    const answer = cancelled ? { success: true, data: null } : answerSchema.safeParse(req.body?.answer);
    if (!answer.success) return res.status(400).json({ error: 'Invalid form answer.' });
    try {
      await runtime.respondForm(req.params.id, req.params.formID, answer.data);
      res.status(204).end();
    } catch (error) {
      res.status(error.message === 'Pending form not found.' ? 404 : 502).json({ error: 'The form reply could not be delivered.' });
    }
  };
  app.post('/api/session/:id/form/:formID/reply', (req, res, next) => replyForm(req, res, next, false));
  app.delete('/api/session/:id/form/:formID', (req, res, next) => replyForm(req, res, next, true));
  // Engines run no background shells.
  app.get('/api/shell', (req, res) => {
    res.json({ location: { directory: directoryOf(req) }, data: [] });
  });
  app.get('/api/permission/request', async (req, res) => {
    try {
      const directory = directoryOf(req);
      const sessions = await store.listSessions({ cwd: directory });
      const ids = new Set(sessions.map((session) => session.id));
      const data = controlBridge.getPendingRequests()
        .filter((pending) => ids.has(pending.sessionId))
        .map((pending) => toPermissionRequest(pending.sessionId, pending));
      res.json({ location: { directory }, data });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Sessions
  // A session starts on the engine it names, else on the engine of its model
  // (picking a model picks its engine), else on the default engine. Its
  // effort is the model's variant when the body sends one, as the composer
  // does for a draft.
  const inheritedPermissionMode = async (parentID, adapter) => {
    const parent = parentID ? await store.getSession(parentID) : null;
    const parentAdapter = parent ? registry.forSession(parent) : null;
    return parentAdapter ? inheritPermissionMode(parent.permissionMode, parentAdapter, adapter) : undefined;
  };

  // A session starts on the account the body names, else on its parent's
  // account when the parent runs on the same engine, else on the host default.
  const initialAccountId = async (body, engine) => {
    if (body.accountId) return body.accountId;
    const parent = body.parentID ? await store.getSession(body.parentID) : null;
    return parent?.engine === engine ? parent.accountId ?? 'default' : undefined;
  };

  const pickedModelId = async (adapter, cwd) => {
    const settings = await dependencies.readSettings?.();
    const listed = adapter.modelCatalog(cwd).models;
    for (const key of ['lastSelectedModel', 'defaultModel']) {
      const [providerID, ...rest] = String(settings?.[key] ?? '').split('/');
      const modelID = rest.join('/');
      if (providerID === adapter.providerID && listed.some((model) => model.id === modelID)) return modelID;
    }
    return undefined;
  };

  // What a guarded session starts is guarded too, or it could hand the call to a child that does not ask.
  const startsGuarded = async (body) => body.guarded === true || (body.parentID ? (await store.getSession(body.parentID))?.guarded === true : false);

  const createSession = async (body, cwd) => {
    if (Object.hasOwn(body, 'accountLabel')) return { error: 'accountLabel is derived from accountId. Remove it and retry.', field: 'accountLabel' };
    if (Object.hasOwn(body, 'accountId') && !accountIdSchema.safeParse(body.accountId).success) return { error: 'accountId must be an account id', field: 'accountId' };
    let adapter = body.engine ? registry.get(body.engine) : registry.forProvider(body.model?.providerID) || defaultEngine;
    if (!adapter) return { error: `Unknown engine: ${body.engine}` };
    try { adapter = accounts.adapter(adapter, await initialAccountId(body, adapter.id)); }
    catch (error) { return { error: error.message, field: 'accountId' }; }
    try { await adapter.ensureModelCatalog?.(cwd); } catch (error) { return { error: error instanceof AccountError ? error.message : 'Model discovery failed for the selected engine.' }; }
    const model = body.model?.id || body.model || await pickedModelId(adapter, cwd) || adapter.modelCatalog(cwd).defaultModel;
    const settings = readSessionSettings({
      model,
      effort: body.effort || body.model?.variant || undefined,
      permissionMode: body.permissionMode,
    }, adapter, model, cwd);
    if (settings.error) return settings;
    const permissionMode = settings.values.permissionMode
      || await inheritedPermissionMode(body.parentID, adapter)
      || adapter.defaultPermissionMode;
    let account;
    try { account = accounts.resolve(adapter.id, adapter.accountId ?? 'default'); }
    catch (error) { return { error: error.message, field: 'accountId' }; }
    const session = await store.createSession({
      ...body,
      accountId: account.id,
      accountLabel: account.label,
      cwd,
      engine: adapter.id,
      model,
      effort: settings.values.effort || adapter.defaultEffort,
      permissionMode,
      guarded: await startsGuarded(body),
    });
    // The agent and model let other clients show the session's engine
    // before they read the full record.
    streamHub.broadcast(session.id, {
      type: 'session.created',
      created: Date.now(),
      data: {
        sessionID: session.id,
        ...(session.parentID ? { parentID: session.parentID } : {}),
        projectID: 'default',
        location: { directory: session.cwd },
        title: session.title,
        agent: adapter.id,
        model: { providerID: adapter.providerID, id: session.model },
      },
    });
    summary.publish(session.id);
    return { session, adapter };
  };

  const deleteSession = async (sessionId) => {
    await runtime.abort(sessionId);
    streamHub.closeSession(sessionId);
    controlBridge.forgetSession(sessionId);
    const deleted = await store.deleteSession(sessionId);
    runtime.forget(sessionId);
    attachments.removeSession(sessionId);
    if (deleted) {
      summary.remove(sessionId);
      // Other clients drop the session from their lists only on this event.
      streamHub.broadcast(sessionId, { type: 'session.deleted', created: Date.now(), data: { sessionID: sessionId } });
    }
    return deleted;
  };

  app.get('/api/sessions', async (req, res) => {
    try {
      res.json(await store.listSessions({ cwd: req.query.directory || req.query.cwd || null }));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/session', async (req, res) => {
    try {
      const cwd = req.query.directory || req.query.cwd || req.headers['x-opencode-directory'] || null;
      const parentID = typeof req.query.parentID === 'string' && req.query.parentID ? req.query.parentID : null;
      const sessions = (await store.listSessions({ cwd })).filter((session) => !parentID || session.parentID === parentID);
      // A session whose engine is no longer registered stays stored but is not listed.
      const data = sessions.flatMap((session) => {
        const registered = registry.forSession(session);
    const adapter = registered;
        return adapter ? [formatWireSession(session, adapter)] : [];
      });
      // One page holds every session: the store is local and small, so there is no next cursor.
      res.json({ data, cursor: { previous: null, next: null } });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/session/active', (req, res) => {
    const active = {};
    for (const id of runtime.runningSessionIds()) {
      active[id] = runtime.isWaitingOnBackground(id) ? { type: 'running', background: true } : { type: 'running' };
    }
    res.json({ data: active });
  });

  app.post('/api/sessions', async (req, res) => {
    try {
      const body = req.body || {};
      const result = await createSession(body, body.cwd || process.cwd());
      if (result.error) return res.status(400).json({ error: result.error, field: result.field });
      res.status(201).json(result.session);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/session', async (req, res) => {
    try {
      const body = req.body || {};
      const cwd = body.location?.directory || directoryOf(req);
      const result = await createSession(body, cwd);
      if (result.error) return res.status(400).json(invalidRequest(result));
      res.status(200).json({ data: formatWireSession(result.session, result.adapter) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Registered before `/api/sessions/:id`, which would read `summary` as a session id.
  app.get('/api/sessions/summary', async (req, res) => {
    try {
      res.json(await summary.list());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.get('/api/sessions/summary/stream', (req, res) => streamSessionSummary(summary, res, {
    heartbeatMs: dependencies.summaryHeartbeatMs,
  }));

  app.get('/api/sessions/:id', async (req, res) => {
    try {
      const session = await store.getSession(req.params.id);
      if (!session) return res.status(404).json({ error: 'Session not found' });
      res.json((await loadStoredSession(session))?.session ?? session);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/session/:id', async (req, res) => {
    try {
      const loaded = await loadSession(req, res);
      if (loaded) res.json({ data: formatWireSession(loaded.session, loaded.adapter) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // Engine and account transitions go through their owning routes. CLI state
  // is written only by the runtime, so clients cannot name another conversation.
  // A model, effort or permission mode the engine does not know is refused before anything is stored.
  const readSessionPatch = (body, { session, adapter }) => {
    if (Object.hasOwn(body ?? {}, 'accountId') || Object.hasOwn(body ?? {}, 'accountLabel')) {
      return { error: 'Change the session account with POST /api/session/:id/account.', field: 'accountId' };
    }
    const {
      engine: _engine,
      id: _id,
      engineState: _engineState,
      handoff: _handoff,
      model,
      effort,
      permissionMode,
      lean,
      noTools,
      guarded,
      ...patch
    } = body || {};
    const settings = readSessionSettings(
      { model: model?.id || model, effort, permissionMode },
      adapter,
      session.model || adapter.modelCatalog(session.cwd).defaultModel,
      session.cwd,
    );
    if (settings.error) return settings;
    const values = { ...patch, ...settings.values };
    // A metadata write comes from a copy the writer read earlier; it must not drop
    // the fallback record the server stored at the end of the turn in between.
    const limitFallbackState = readLimitFallbackState(session);
    if (values.metadata && limitFallbackState) {
      values.metadata = { ...values.metadata, openchamber: { ...values.metadata.openchamber, limitFallback: limitFallbackState } };
    }
    if (lean !== undefined) values.lean = lean === true;
    if (noTools !== undefined) values.noTools = noTools === true;
    // Turned on, never off: the session itself can reach this route.
    if (guarded === true) values.guarded = true;
    return { patch: values };
  };

  // Stores the patch, then hands a new permission mode to the session's live
  // CLI: Claude switches a running process at once, any other change
  // reaches the CLI with the next prompt (`applyPermissionMode`).
  const patchSession = async (loaded, body) => {
    const read = readSessionPatch(body, loaded);
    if (read.error) return read;
    const session = await store.updateSession(loaded.session.id, read.patch);
    if (typeof read.patch.title === 'string') announceTitle(session.id, session.title);
    if (read.patch.archived !== undefined) announceArchive(session);
    if (read.patch.metadata) announceMetadata(session.id, session.metadata);
    if (read.patch.model || read.patch.effort || read.patch.permissionMode) announceSettings(session, loaded.adapter);
    if (read.patch.permissionMode) await runtime.applyPermissionMode(loaded.session.id, read.patch.permissionMode);
    summary.publish(loaded.session.id);
    return { session };
  };

  const agentPermissions = createAgentPermissionControl({
    store,
    registry,
    applyPermissionMode: (loaded, permissionMode) => patchSession(loaded, { permissionMode }),
  });

  app.patch('/api/sessions/:id', serialSession(async (req, res) => {
    try {
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const result = await patchSession(loaded, req.body);
      if (result.error) return res.status(400).json({ error: result.error, field: result.field });
      res.json(result.session);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }));

  app.patch('/api/session/:id', serialSession(async (req, res) => {
    try {
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const result = await patchSession(loaded, req.body);
      if (result.error) return res.status(400).json(invalidRequest(result));
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  }));

  app.delete('/api/sessions/:id', async (req, res) => {
    try {
      const deleted = await deleteSession(req.params.id);
      if (!deleted) return res.status(404).json({ error: 'Session not found' });
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.delete('/api/session/:id', async (req, res) => {
    try {
      await deleteSession(req.params.id);
      res.status(204).end();
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // `/btw` and "fork from message" ask for a new session holding the stored messages
  // before `before` (all of them without it), on the same engine and account. A CLI
  // cannot resume a copy of another session's transcript, so the fork is marked for
  // handoff: its first prompt carries the copied conversation (handoff.js).
  app.post('/api/session/:id/fork', async (req, res) => {
    try {
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const { session: parent } = loaded;
      const before = req.body?.before;
      const history = await store.getMessages(parent.id);
      const cut = before ? history.findIndex((message) => message.id === before) : history.length;
      if (cut < 0) return res.status(400).json(invalidRequest({ error: `Unknown message: ${before}`, field: 'before' }));

      const result = await createSession({
        engine: parent.engine,
        model: parent.model,
        effort: parent.effort,
        permissionMode: parent.permissionMode,
        guarded: parent.guarded,
        title: parent.title,
        accountId: parent.accountId ?? 'default',
      }, parent.cwd);
      if (result.error) return res.status(400).json(invalidRequest(result));
      await store.copyMessages(parent.id, result.session.id, cut);
      const fork = cut > 0 ? await store.updateSession(result.session.id, { handoff: true }) : result.session;
      summary.publish(fork.id);
      res.status(200).json({ data: formatWireSession(fork, result.adapter) });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/session/:id/agent', (req, res) => {
    res.status(204).end();
  });
  const syntheticExtrasSchema = z.object({
    id: z.string().min(1).optional(),
    description: z.string().optional(),
    metadata: z.record(z.string(), z.json()).optional(),
    resume: z.boolean().optional(),
  });
  const pendingSynthetic = new Map();
  const takeSynthetic = (sessionId) => {
    const context = pendingSynthetic.get(sessionId) ?? [];
    pendingSynthetic.delete(sessionId);
    return context;
  };

  app.post('/api/session/:id/view', async (req, res) => {
    if (!Number.isFinite(req.body?.idle)) {
      return res.status(400).json(invalidRequest({ error: 'idle must be a number', field: 'idle' }));
    }
    if (!await store.getSession(req.params.id)) return res.status(404).json({ error: 'Session not found' });
    res.status(204).end();
  });

  const hasSynthetic = async (sessionId, id) => (pendingSynthetic.get(sessionId) ?? []).some((item) => item.id === id)
    || (await store.getMessages(sessionId)).some((message) => message.context?.some((item) => item?.id === id));

  const accountName = (session) => ((session.accountId ?? 'default') === 'default' ? "This computer's account" : session.accountLabel || session.accountId);

  const prepareTurn = async (loaded, body) => {
    const { adapter, session, accountError } = loaded;
    if (accountError) {
      throw new AccountError(`This session's ${adapter.displayName} account "${accountName(session)}" cannot be used (${accountError.message}). Choose another account for this session.`, 409);
    }
    await adapter.ensureModelCatalog?.(session.cwd);
    const options = resolveTurnOptions(body, session, adapter);
    if (options.error) throw new AccountError(options.error);
    const auth = await adapter.auth.status();
    if (auth?.loggedIn !== true) throw new AccountError(`Sign in to this session's ${adapter.displayName} account "${accountName(session)}" before sending a message.`, 409);
    return { session, adapter, ...options };
  };

  // Only the session's own account route moves it to another account of its
  // engine. The CLI restarts on the new account's home, and a session with
  // history hands the conversation over (handoff.js).
  app.post('/api/session/:id/account', serialSession(async (req, res) => {
    try {
      const requested = accountIdSchema.safeParse(req.body?.accountId);
      if (!requested.success) {
        return res.status(400).json(invalidRequest({ error: 'accountId is required', field: 'accountId' }));
      }
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const target = accounts.adapter(registry.forSession(loaded.session), requested.data);
      const account = accounts.resolve(target.id, target.accountId ?? 'default');
      if (!loaded.accountError && (loaded.session.accountId ?? 'default') === account.id) {
        return res.json({ data: formatWireSession(loaded.session, target) });
      }
      if (runtime.isTurnActive(loaded.session.id)) {
        throw new AccountError('This session is still answering. Switch its account once it is done.', 409);
      }
      return await accounts.use(target, async () => {
        if ((await target.auth.status())?.loggedIn !== true) {
          throw new AccountError(`Sign in to the ${target.displayName} account "${account.label}" before moving this session to it.`, 409);
        }
        await target.ensureModelCatalog?.(loaded.session.cwd);
        const model = loaded.session.model;
        if (model && !target.modelCatalog(loaded.session.cwd).models.some((candidate) => candidate.id === model)) {
          throw new AccountError(`The ${target.displayName} account "${account.label}" does not offer model ${model}. Choose another model first.`);
        }
        const session = await runtime.bindAccount(loaded.session, target);
        // Every window re-reads accounts on `model.updated`, so one still
        // showing this session stops naming the account it left.
        accountChanged(target.id);
        summary.publish(session.id);
        res.json({ data: formatWireSession(session, target) });
      });
    } catch (err) {
      res.status(err instanceof AccountError ? err.status : 500).json({ error: err.message });
    }
  }));

  const wakeWithSynthetic = (loaded) => accounts.use(loaded.adapter, async () => {
    const prepared = await prepareTurn(loaded, {});
    await runtime.prompt({ ...prepared, text: '', context: takeSynthetic(loaded.session.id) });
  });

  app.post('/api/session/:id/synthetic', serialSession(async (req, res) => {
    try {
      const text = req.body?.text;
      if (typeof text !== 'string' || !text.trim()) {
        return res.status(400).json(invalidRequest({ error: 'Synthetic text is required', field: 'text' }));
      }
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const extras = syntheticExtrasSchema.safeParse(req.body);
      const { resume, ...fields } = extras.success ? extras.data : {};
      if (fields.id && await hasSynthetic(loaded.session.id, fields.id)) {
        return res.status(409).json({ _tag: 'ConflictError', message: `The session already has a message ${fields.id}`, resource: fields.id });
      }
      const item = runtime.admitSynthetic(loaded.session.id, { text, ...fields });
      pendingSynthetic.set(loaded.session.id, [...(pendingSynthetic.get(loaded.session.id) ?? []), item]);
      if (resume) {
        try {
          await wakeWithSynthetic(loaded);
        } catch (error) {
          const pending = (pendingSynthetic.get(loaded.session.id) ?? []).filter((candidate) => candidate !== item);
          if (pending.length > 0) pendingSynthetic.set(loaded.session.id, pending);
          else pendingSynthetic.delete(loaded.session.id);
          throw error;
        }
      }
      res.json({ success: true });
    } catch (err) {
      res.status(err instanceof AccountError ? err.status : 500).json({ error: err.message });
    }
  }));

  // The model picker lists every engine's models. Picking another engine's model moves the
  // chat to that engine once no turn is running. A CLI cannot continue another CLI's
  // transcript, so a chat with history is marked for handoff (handoff.js).
  app.post('/api/session/:id/model', serialSession(async (req, res) => {
    try {
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const requested = req.body?.model?.id || req.body?.model;
      const registeredTarget = registry.forProvider(req.body?.model?.providerID) || registry.forSession(loaded.session);
      const target = registeredTarget.id === loaded.adapter.id
        ? loaded.adapter
        : accounts.adapter(registeredTarget, sessionAccountFor(loaded.session, registeredTarget.id)
          ?? await initialAccountId({ parentID: loaded.session.parentID }, registeredTarget.id));
      return await accounts.use(target, async () => {
        await target.ensureModelCatalog?.(loaded.session.cwd);
        const model = target.modelCatalog(loaded.session.cwd).models.find((candidate) => candidate.id === requested);
        if (!model) {
          return res.status(400).json({ error: `Unknown model for ${target.displayName}: ${String(requested)}` });
        }
        const efforts = modelEfforts(target, model);
        const variant = req.body?.model?.variant;
        const effort = efforts.includes(variant) ? variant : undefined;

        if (target.id === loaded.adapter.id) {
          const patch = { model: requested };
          // Without a variant the session keeps its effort, unless the new
          // model does not offer it: Codex models differ in the efforts they take.
          if (effort) patch.effort = effort;
          else if (efforts.length > 0 && !efforts.includes(loaded.session.effort)) patch.effort = target.defaultEffort;
          announceSettings(await store.updateSession(req.params.id, patch), target);
          return res.status(204).end();
        }

        if (runtime.isTurnActive(req.params.id)) {
          return res.status(409).json({
            error: `${loaded.adapter.displayName} is still answering. Switch to ${target.displayName} once it is done.`,
          });
        }
        const auth = await target.auth.status();
        if (auth?.loggedIn !== true) throw new AccountError(`Sign in to the active ${target.displayName} account before switching engines.`, 409);
        const history = await store.getMessages(req.params.id);
        const account = accounts.resolve(target.id, target.accountId ?? 'default');
        await runtime.retireIdleSession(req.params.id);
        const moved = await store.updateSession(req.params.id, {
          engine: target.id,
          accountId: account.id,
          accountLabel: account.label,
          engineAccounts: { ...loaded.session.engineAccounts, [loaded.adapter.id]: loaded.session.accountId ?? 'default' },
          model: requested,
          effort: effort || target.defaultEffort,
          permissionMode: loaded.session.parentID
            ? inheritPermissionMode(loaded.session.permissionMode, loaded.adapter, target)
            : carryPermissionMode(loaded.session.permissionMode, loaded.adapter, target),
          engineState: null,
          handoff: history.length > 0 || undefined,
        });
        announceSettings(moved, target);
        summary.publish(req.params.id);
        res.status(204).end();
      });
    } catch (err) {
      res.status(err instanceof AccountError ? err.status : 500).json({ error: err.message });
    }
  }));

  // Messages
  app.get('/api/sessions/:id/messages', async (req, res) => {
    try {
      res.json(await store.getMessages(req.params.id));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // The OpenCode 2.x message routes (wire-messages.js): stored messages and
  // the answers of turns still running, so a reload mid-turn keeps the turn,
  // a page waiting for the user included.
  const readHistory = async ({ session, adapter }) => outlineHistory({
    stored: await store.getMessages(session.id),
    running: runtime.openMessages(session.id),
    session,
    adapter,
  });

  app.get('/api/session/:id/message', async (req, res) => {
    try {
      const query = historyQuerySchema.safeParse(req.query);
      if (!query.success) {
        return res.status(400).json({ _tag: 'InvalidRequestError', message: z.prettifyError(query.error) });
      }
      // A cursor carries its own order, and OpenCode refuses to be given both.
      if (query.data.cursor !== undefined && query.data.order !== undefined) {
        return res.status(400).json({ _tag: 'InvalidRequestError', message: 'A cursor cannot be combined with an order', field: 'order' });
      }
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const page = readHistoryPage(await readHistory(loaded), query.data);
      if (!page) return res.status(400).json({ _tag: 'InvalidCursorError', message: 'The cursor names no message of this session' });
      res.json({ data: page.data.map((entry) => entry.read()), cursor: { previous: null, next: page.next } });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/session/:id/message/:messageID', async (req, res) => {
    try {
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const { id: sessionID, messageID } = req.params;
      const message = (await readHistory(loaded)).find((candidate) => candidate.id === messageID);
      if (!message) {
        return res.status(404).json({ _tag: 'MessageNotFoundError', sessionID, messageID, message: 'Message not found' });
      }
      res.json({ data: message.read() });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  registerAttachmentRoutes(app, { attachments });

  const handlePrompt = async (req, res, isWireEnvelope) => {
    const body = req.body || {};
    const text = body.text || body.prompt || body.message || '';
    const parsedFiles = promptFilesSchema.safeParse(body.files ?? []);
    if (!parsedFiles.success) {
      return res.status(400).json(invalidRequest({ error: `files must list at most ${MAX_PROMPT_FILES} { uri, name } entries`, field: 'files' }));
    }
    const files = parsedFiles.data;
    if (!text && files.length === 0) return res.status(400).json({ error: 'Prompt text is required' });
    const promptId = promptIdSchema.safeParse(body.id);
    if (!promptId.success) {
      return res.status(400).json({ _tag: 'InvalidRequestError', message: 'id must be a message id such as msg_0123abc', field: 'id' });
    }
    const messageID = promptId.data ?? undefined;

    try {
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      await autoResume.noteUserPrompt(loaded.session.id);
      return await accounts.use(loaded.adapter, async () => {
        const prepared = await prepareTurn(loaded, body);
        if (messageID && (await store.getMessages(loaded.session.id)).some((message) => message.id === messageID)) {
          return res.status(409).json({ _tag: 'ConflictError', message: `The session already has a message ${messageID}`, resource: messageID });
        }

        const claimed = await attachments.claim(loaded.session.id, files);
        const { assistantMessageID } = await runtime.prompt({
          ...prepared,
          text,
          attachments: claimed,
          context: takeSynthetic(loaded.session.id),
          messageID,
          origin: readPromptOrigin(body.metadata, { lastOriginOf: (id) => runtime.lastOriginOf(id) }),
        }).finally(() => {
          if (titler) {
            void Promise.resolve().then(() => {
              return accounts.use(prepared.adapter, () => titler.titleSession(loaded.session.id, prepared.adapter));
            }).catch(() => {});
          }
        });
        if (isWireEnvelope) {
          res.json({ data: { id: assistantMessageID } });
        } else {
          res.json({ success: true, sessionId: loaded.session.id });
        }
      });
    } catch (err) {
      if (err instanceof AttachmentError) return res.status(err.status).json({ _tag: 'InvalidRequestError', message: err.message, field: 'files', error: err.message });
      res.status(err instanceof AccountError ? err.status : 500).json({ error: err.message });
    }
  };

  app.post('/api/sessions/:id/prompt', serialSession((req, res) => handlePrompt(req, res, false)));
  app.post('/api/session/:id/prompt', serialSession((req, res) => handlePrompt(req, res, true)));
  app.post('/api/session/:id/message', serialSession((req, res) => handlePrompt(req, res, true)));
  app.post('/api/session/:id/command', serialSession((req, res) => {
    const cmd = req.body?.name || req.body?.command || '';
    const text = req.body?.text || '';
    req.body = { ...req.body, prompt: `${cmd} ${text}`.trim() };
    return handlePrompt(req, res, true);
  }));

  // Permission replies
  const replyPermission = (sessionId, requestId, decision) => (
    controlBridge.resolvePendingRequest(sessionId, requestId, decision)
  );

  const allowRestOfChat = (sessionId, requestId) => {
    const isPending = controlBridge.getPendingRequests(sessionId).some((item) => item.requestId === requestId);
    if (!isPending) return false;
    controlBridge.allowSession(sessionId, requestId);
    return true;
  };

  app.post('/api/sessions/:id/permission', (req, res) => {
    const { requestId, decision } = req.body || {};
    if (!requestId || !['allow', 'deny'].includes(decision)) {
      return res.status(400).json({ error: 'requestId and decision ("allow"|"deny") are required' });
    }
    if (!replyPermission(req.params.id, requestId, decision)) {
      return res.status(404).json({ error: 'Pending permission request not found' });
    }
    res.json({ success: true });
  });

  // The UI sends OpenCode's replies: `once` allows this call, `always` every call
  // of the chat until it is deleted, `reject` denies this call.
  const WIRE_DECISIONS = { once: 'allow', always: 'allow', reject: 'deny' };
  app.post('/api/session/:id/permission/:requestID/reply', (req, res) => {
    const decision = WIRE_DECISIONS[req.body?.decision];
    if (!decision) {
      return res.status(400).json({ error: 'decision must be "once", "always" or "reject"' });
    }
    const replied = req.body.decision === 'always'
      ? allowRestOfChat(req.params.id, req.params.requestID)
      : replyPermission(req.params.id, req.params.requestID, decision);
    if (!replied) {
      return res.status(404).json({ error: 'Pending permission request not found' });
    }
    res.status(204).end();
  });

  const formNotFound = (res, formID) => res.status(404).json({ _tag: 'FormNotFoundError', formID, message: 'Form request not found' });
  app.post('/api/session/:id/form/:formID/reply', (req, res) => {
    const answer = formAnswerSchema.safeParse(req.body?.answer);
    if (!answer.success) {
      return res.status(400).json({ _tag: 'InvalidRequestError', message: 'answer must map each field key to its value', field: 'answer' });
    }
    const origin = parsePromptOrigin(req.body.origin);
    if (!controlBridge.answerQuestion(req.params.id, req.params.formID, answer.data, origin)) return formNotFound(res, req.params.formID);
    res.status(204).end();
  });
  app.delete('/api/session/:id/form/:formID', (req, res) => {
    if (!controlBridge.answerQuestion(req.params.id, req.params.formID, null)) return formNotFound(res, req.params.formID);
    res.status(204).end();
  });

  // Abort
  const stopSession = async (sessionId) => {
    const stopped = await runtime.abort(sessionId);
    // Nothing was running here, but the client asking to stop believes
    // something was: settle it the way a real stop would.
    if (!stopped) streamHub.broadcast(sessionId, executionEvent(sessionId, 'interrupted'));
    return stopped;
  };
  const handleAbort = async (req, res) => {
    await stopSession(req.params.id);
    res.json({ success: true });
  };
  app.post('/api/sessions/:id/abort', handleAbort);
  app.post('/api/session/:id/abort', handleAbort);
  app.post('/api/session/:id/interrupt', async (req, res) => {
    res.json({ interrupted: await stopSession(req.params.id) });
  });

  // Sends a prompt the server itself decided on (an automatic resume or the
  // first prompt of a transferred session), on the session's own settings.
  // Runs in the session's operation queue on the record read inside it, so an
  // account switch either lands before this turn or waits until it started.
  const promptSession = (stored, text) => runtime.runSessionOperation(stored.id, async () => {
    const current = await store.getSession(stored.id);
    if (!current) throw new Error('Session not found');
    const loaded = await loadStoredSession(current);
    if (!loaded) throw new Error(`Session engine is not available: ${current.engine}`);
    await accounts.use(loaded.adapter, async () => {
      const prepared = await prepareTurn(loaded, {});
      await runtime.prompt({ ...prepared, text, context: takeSynthetic(current.id) });
    });
  });

  const fetchScopedQuota = dependencies.fetchQuota
    ? async (engineId, accountId) => {
        if (engineId !== 'claude' && engineId !== 'codex') return dependencies.fetchQuota(engineId);
        const account = accounts.resolve(engineId, accountId);
        return dependencies.fetchQuota(engineId, account.id === 'default' ? undefined : {
          accountId: account.id,
          configDir: accounts.home(engineId, account.id),
        });
      }
    : null;

  const autoResume = createAutoResume({
    store,
    resumeSession: promptSession,
    announce: announceMetadata,
    fetchQuota: fetchScopedQuota,
  });

  // Moves an idle session to another engine, account or model after a limit.
  // The permission mode only ever stays or drops (`inheritPermissionMode`):
  // a mode the target engine lacks becomes its nearest stricter one.
  const moveForLimit = (stored, entry) => runtime.runSessionOperation(stored.id, async () => {
    const current = await store.getSession(stored.id);
    if (!current) throw new Error('Session not found');
    if (runtime.isTurnActive(current.id)) throw new AccountError('This session is still answering.', 409);
    const source = registry.forSession(current);
    const registeredTarget = registry.get(entry.engine);
    if (!source || !registeredTarget) throw new AccountError(`Engine ${entry.engine} is not available`, 409);
    const target = accounts.adapter(registeredTarget, entry.accountId);
    return accounts.use(target, async () => {
      if ((await target.auth.status())?.loggedIn !== true) throw new AccountError(`${target.displayName} account ${entry.accountId} is signed out`, 409);
      await target.ensureModelCatalog?.(current.cwd);
      const catalog = target.modelCatalog(current.cwd);
      const sameEngine = target.id === current.engine;
      const modelId = entry.model ?? (sameEngine ? current.model : catalog.defaultModel);
      const model = catalog.models.find((candidate) => candidate.id === modelId);
      if (!model) throw new AccountError(`${target.displayName} does not offer model ${modelId}`);
      const account = accounts.resolve(target.id, target.accountId ?? 'default');
      const efforts = modelEfforts(target, model);
      await runtime.retireIdleSession(current.id);
      const history = await store.getMessages(current.id);
      const moved = await store.updateSession(current.id, {
        engine: target.id,
        accountId: account.id,
        accountLabel: account.label,
        engineAccounts: sameEngine ? current.engineAccounts : { ...current.engineAccounts, [current.engine]: current.accountId ?? 'default' },
        model: modelId,
        effort: efforts.includes(current.effort) ? current.effort : target.defaultEffort,
        permissionMode: inheritPermissionMode(current.permissionMode, source, target),
        engineState: null,
        handoff: history.length > 0 || undefined,
      });
      accountChanged(target.id);
      summary.publish(current.id);
      return moved;
    });
  });

  const limitFallback = createLimitFallback({
    readSettings: async () => (await dependencies.readSettings?.()) ?? null,
    store,
    moveSession: moveForLimit,
    resumeSession: promptSession,
    announce: announceMetadata,
    resolveReset: (session, message) => resolveLimitReset({
      message,
      engineId: session.engine,
      fetchQuota: fetchScopedQuota ? (engineId) => fetchScopedQuota(engineId, session.accountId ?? 'default') : null,
    }),
    isTurnActive: (sessionId) => runtime.isTurnActive(sessionId),
    notify: dependencies.notifyLimitFallback,
    marksFile: path.join(path.dirname(store.storagePath), 'limit-marks.json'),
  });
  // Vega's sessions are the only ones created lean (vega/hosts.js).
  const isVegaSession = (session) => session.lean === true;

  runtime.subscribeTurnEnd((sessionId, outcome, error) => {
    const recordLimit = () => autoResume.noteTurnEnded(sessionId, outcome, error);
    const handled = outcome === 'failed'
      ? limitFallback.handleLimit(sessionId, error, { isVegaSession })
      : Promise.resolve({ action: 'none' });
    handled
      .then((result) => (result.action === 'switched' ? undefined : recordLimit()))
      .catch((err) => {
        console.warn(`[engine] Could not handle the usage limit of session ${sessionId}:`, err?.message ?? err);
        return recordLimit();
      })
      .catch((err) => {
        console.warn(`[engine] Could not record the usage limit of session ${sessionId}:`, err?.message ?? err);
      });
  });
  autoResume.restore().catch((err) => {
    console.warn('[engine] Could not restore scheduled resumes:', err?.message ?? err);
  });
  limitFallback.restore().catch((err) => {
    console.warn('[engine] Could not restore limit fallback returns:', err?.message ?? err);
  });

  // The account a new session should start on, given the accounts' limits:
  // Vega asks before it opens a session, so it never needs its own copy.
  app.get('/api/engines/:engine/limit-fallback/account', async (req, res) => {
    const registered = registry.get(req.params.engine);
    if (!registered) return res.status(404).json({ error: 'Unknown engine' });
    const preferred = accountIdSchema.safeParse(req.query.preferred);
    const signedIn = async (accountId) => (await accounts.adapter(registered, accountId).auth.status())?.loggedIn === true;
    try {
      const accountId = await limitFallback.pickAccount(registered.id, preferred.success ? preferred.data : 'default', signedIn);
      res.json({ accountId, limits: limitFallback.limits() });
    } catch (err) {
      res.status(err instanceof AccountError ? err.status : 500).json({ error: err.message });
    }
  });

  const autoResumeBodySchema = z.object({
    enabled: z.boolean(),
    resumeAt: z.number().int().positive().nullish(),
    prompt: z.string().max(10_000).nullish(),
  });
  app.post('/api/session/:id/auto-resume', async (req, res) => {
    const parsed = autoResumeBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json(invalidRequest({ error: 'enabled must be a boolean; resumeAt a time in ms; prompt a string', field: 'autoResume' }));
    try {
      const loaded = await loadSession(req, res);
      if (!loaded) return;
      const { enabled, resumeAt, prompt } = parsed.data;
      if (resumeAt && resumeAt <= Date.now()) return res.status(400).json(invalidRequest({ error: 'resumeAt must be in the future', field: 'resumeAt' }));
      const state = await autoResume.configure(loaded.session.id, { enabled, resumeAt: resumeAt ?? undefined, prompt });
      res.json({ data: state });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  registerSessionTransferRoutes(app, {
    store,
    registry,
    accounts,
    runtime,
    loadSession,
    createSession,
    promptSession,
    announceMetadata,
    isEnterpriseMode,
    readSettings: dependencies.readSettings,
    fallbackCwd: () => process.cwd(),
  });

  // Live events
  app.get('/api/sessions/:id/stream', (req, res) => {
    streamHub.subscribe(req.params.id, res);
  });
  app.get('/api/event', (req, res) => {
    streamHub.subscribe(req.query.sessionId || 'global', res);
  });
  app.get('/api/global/event', (req, res) => {
    streamHub.subscribe('global', res);
  });

  return {
    summary,
    agentPermissions,
    shutdown: async () => {
      unsubscribeAccountCatalog();
      autoResume.stop();
      limitFallback.stop();
      await runtime.shutdown();
      await remoteControl?.shutdown();
      await Promise.all(registry.list().map((adapter) => adapter.shutdown?.()));
    },
  };
};

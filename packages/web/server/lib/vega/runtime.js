import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { z } from 'zod';
import { WebSocketServer } from 'ws';

import { readVoiceKey } from '../tts/voice-keys.js';
import { isEnterpriseMode } from '../enterprise-mode.js';
import { isUnsafeUnauthenticatedLanAllowed } from '../security/bind-host.js';
import { isOpaqueOriginRequest, isPasswordlessSocketOriginAllowed } from '../security/request-security.js';
import { internalAuthHeaders } from '../ui-auth/internal-credential.js';
import { createAccountChoice } from './accounts.js';
import { createBrain, isBrainTitle } from './brain.js';
import { mainSessionFor } from './main-session.js';
import { createAlwaysApprovals } from './always-approvals.js';
import { createTodayApprovals } from './today-approvals.js';
import { createApprovalAudit } from './approval-audit.js';
import { createBroker } from './broker.js';
import { resolveGeminiKey } from './config.js';
import { createChats } from './chats.js';
import { createConversationLog } from './conversation-log.js';
import { createFallbackBrain } from './fallback-brain.js';
import { createFastTalker } from './fast-talker.js';
import { createGeminiLiveSession } from './gemini-live.js';
import { LOCAL_HOST_ID, createHostRegistry, readVegaHosts } from './hosts.js';
import { createJobStore } from './jobs.js';
import { createManager } from './manager.js';
import { clearMedia } from './media-store.js';
import { readVegaSettings } from './settings.js';
import { createVegaHome } from './vega-home.js';
import { speakWithSay, synthesizeWithPiper } from './fallback-speech.js';
import { createVegaVoice } from './voice.js';
import { createReviewNotices } from './video-review-notices.js';
import { createReviewSessions } from './video-review-sessions.js';
import { createVideoReview } from './video-review.js';
import { EXPLAIN_WARM_UP_PROMPT } from './tools.js';

const VEGA_WS_PATH = '/api/vega/ws';
const VEGA_WS_MAX_PAYLOAD_BYTES = 512 * 1024;
const VEGA_WS_HEARTBEAT_INTERVAL_MS = 30000;
const READER_MAX_TURNS = 10;

const parseRequestPathname = (url) => {
  try {
    return new URL(url, 'http://localhost').pathname;
  } catch {
    return String(url ?? '').split('?')[0];
  }
};

const localHostLabel = () => os.hostname().replace(/\.local$/, '');

const pickedAccountSchema = z.object({ accountId: z.string().min(1) });

/**
 * Registers `/api/vega/ws` behind the same origin and UI-auth gate as the dictation socket, and owns the
 * broker's lifetime. The broker starts with the server when Vega is enabled, so jobs persisted before a
 * restart are followed again, and otherwise on the first connection after it is enabled.
 */
export function createVegaRuntime({
  server,
  uiAuthController,
  isRequestOriginAllowed,
  rejectWebSocketUpgrade,
  dataDir,
  getPort,
  readSettingsFromDiskMigrated,
  env = process.env,
  createGemini = createGeminiLiveSession,
  dictationService,
  sendPhonePush,
  isAtComputer,
  platform = process.platform,
  fetchImpl = fetch,
  heartbeatMs = VEGA_WS_HEARTBEAT_INTERVAL_MS,
  logger = console,
}) {
  const vegaDir = path.join(dataDir, 'vega');
  const mediaDir = path.join(vegaDir, 'media');
  const conversationLog = createConversationLog({ dir: path.join(vegaDir, 'conversations'), logger });
  const alwaysApprovals = createAlwaysApprovals({ file: path.join(vegaDir, 'always-approvals.json'), logger });
  const todayApprovals = createTodayApprovals({ file: path.join(vegaDir, 'today-approvals.json'), logger });
  const videoReview = createVideoReview({ keyFile: path.join(dataDir, 'hikaye-review.key'), url: env.VEGA_REVIEW_URL || undefined });
  const reviewSessions = createReviewSessions({
    bindingFile: path.join(dataDir, 'hikaye-review-session.json'),
    file: path.join(vegaDir, 'review-messages.json'),
    reviews: videoReview,
    send: async (message, device) => {
      if (!broker) throw new Error('Vega is off');
      return broker.sendToSession(message, device);
    },
    labelOf: (hostId) => hostLabelOf(hostId),
    logger,
  });
  const reviewNotices = sendPhonePush
    ? createReviewNotices({ file: path.join(vegaDir, 'review-notices.json'), readBoard: reviewSessions.board, push: sendPhonePush, logger })
    : null;
  const auditLogPath = path.join(vegaDir, 'auto-approvals.jsonl');
  let settings = readVegaSettings({});
  let broker = null;
  let hostLabelOf = () => undefined;
  let voice = null;
  let starting = null;
  let stopped = false;
  let routeBrainSend = null;
  let chats = null;
  // Opened with Vega's first use: that is when the history there was becomes a chat.
  const openChats = () => {
    chats ??= createChats({ dir: path.join(vegaDir, 'chats'), legacyDir: path.join(vegaDir, 'conversations'), log: conversationLog, logger });
    return chats;
  };

  const refreshSettings = async () => {
    settings = readVegaSettings(await readSettingsFromDiskMigrated());
    return settings;
  };

  const geminiKey = () => resolveGeminiKey(settings.geminiEndpoint, env).key;

  // Enterprise mode refuses outside services.
  const cloudKey = (read) => (isEnterpriseMode() ? undefined : read());

  const localUrl = () => `http://127.0.0.1:${getPort()}`;

  const notify = (title, body) => {
    void fetchImpl(`${localUrl()}/api/notifications/emit`, {
      method: 'POST',
      headers: { ...internalAuthHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, body, tag: 'vega' }),
    }).catch((error) => logger.warn('[vega] notification failed:', error.message));
  };

  const startBroker = async () => {
    fs.mkdirSync(vegaDir, { recursive: true });
    let remoteHosts = [];
    try {
      remoteHosts = await readVegaHosts(dataDir);
    } catch (error) {
      logger.warn('[vega] vega-hosts.json ignored:', error.message);
    }
    const hosts = createHostRegistry({
      hosts: [{ id: LOCAL_HOST_ID, label: localHostLabel(), url: localUrl(), headers: internalAuthHeaders() }, ...remoteHosts],
      fetchImpl,
      onConnect: (hostId) => broker?.hostConnected(hostId),
      onReconnect: (hostId) => void broker?.refreshHostJobs(hostId),
      onDisconnect: (hostId) => broker?.hostLost(hostId),
      speakerOf: () => broker?.speaker() ?? {},
    });
    const accountChoice = createAccountChoice(path.join(vegaDir, 'accounts.json'));
    hostLabelOf = (hostId) => (hosts.has(hostId) ? hosts.labelOf(hostId) : undefined);
    const vegaHome = createVegaHome({ hosts, file: path.join(vegaDir, 'homes.json') });
    // The group only tidies the sidebar: a host that cannot make one still runs the session, at the top level.
    const homeFor = (hostId, directory) =>
      vegaHome.homeFor(hostId, directory).catch((error) => logger.warn('[vega] no Vega group session:', error.message));
    // The account Vega picked on that host, unless it is at its limit and the host's limit order (Settings →
    // Engines) names the next one; a host without that route keeps the pick.
    const vegaAccount = async (hostId) => {
      const preferred = accountChoice.get(hostId);
      const picked = await hosts
        .getJson(hostId, `/api/engines/claude/limit-fallback/account?preferred=${encodeURIComponent(preferred)}`)
        .catch(() => null);
      return pickedAccountSchema.safeParse(picked).data?.accountId ?? preferred;
    };
    const adopted = new Set();
    // Every session Vega opens itself starts on the account Vega was switched to on that host, under its group.
    const vegaHosts = {
      ...hosts,
      createRestrictedSession: async (hostId, options) =>
        hosts.createRestrictedSession(hostId, { ...options, accountId: await vegaAccount(hostId), parentID: await homeFor(hostId, options.directory) }),
      adoptSession: async (hostId, sessionId, directory) => {
        if (adopted.has(sessionId)) return;
        adopted.add(sessionId);
        await vegaHome.adopt(hostId, sessionId, directory).catch((error) => logger.warn('[vega] session stays outside its group:', error.message));
      },
    };
    const manager = createManager({
      hosts: vegaHosts,
      directory: vegaDir,
      stateFile: path.join(vegaDir, 'manager.json'),
      vaultDir: settings.vaultDir,
    });
    const fallbackBrain = createFallbackBrain({ hosts: vegaHosts, directory: vegaDir, stateFile: path.join(vegaDir, 'brain.json') });
    // Its own session: every turn carries up to 6 KB of a file, so it is replaced sooner than the fallback brain.
    const reader = createFallbackBrain({
      hosts: vegaHosts,
      directory: vegaDir,
      stateFile: path.join(vegaDir, 'reader.json'),
      title: 'Vega Okuyucu',
      warmUpPrompt: EXPLAIN_WARM_UP_PROMPT,
      maxTurns: READER_MAX_TURNS,
    });
    openChats();
    const isAnyBrain = (id) => brain.isBrain(LOCAL_HOST_ID, id) || Boolean(chats.chatOf(LOCAL_HOST_ID, id));
    const brain = createBrain({
      hosts: vegaHosts,
      homeFor,
      accountFor: vegaAccount,
      directory: vegaDir,
      permissionModeFor: () => ({ permissionMode: 'auto' }),
      brainModel: () => settings.brainModel,
      outputDir: path.join(mediaDir, 'out'),
      onOpened: chats.setBrain,
    });
    const talker = createFastTalker({
      hosts: vegaHosts,
      directory: vegaDir,
      stateFile: path.join(vegaDir, 'talker.json'),
      model: () => settings.talkerModel,
    });
    routeBrainSend = ({ callerSessionId, sessionId }) =>
      isAnyBrain(callerSessionId)
        ? mainSessionFor({
            sessionId,
            parentOf: (id) => vegaHosts.sessionParent(LOCAL_HOST_ID, id),
            isHome: (id) => vegaHome.isHome(LOCAL_HOST_ID, id),
            isBrain: async (id) => isAnyBrain(id) || isBrainTitle(await vegaHosts.sessionTitle(LOCAL_HOST_ID, id)),
          })
        : sessionId;
    const speakLocally =
      platform === 'darwin' ? (text) => speakWithSay(text, { turkishVoice: settings.fallbackVoice }) : (text) => synthesizeWithPiper(text, dictationService);
    // The first request starts the download, so the model is there before a line needs it.
    if (platform !== 'darwin') void speakLocally('Hazır.').catch(() => {});
    // The keys and settings are read for every line, so one saved while the server runs is used from the next line on.
    voice = createVegaVoice({
      settings: () => settings,
      elevenLabsKey: () => cloudKey(() => readVoiceKey('elevenlabs')),
      googleKey: () => cloudKey(geminiKey),
      names: () => broker?.names() ?? settings.sttHints,
      dictationService,
      speakLocally,
      elevenLabsUrl: env.VEGA_ELEVENLABS_URL || undefined,
      googleUrl: env.VEGA_GOOGLE_HEARING_URL || undefined,
      onChange: () => broker?.publishState(),
      fetchImpl,
      logger,
    });
    return createBroker({
      createGemini,
      createFallback: voice.createSession,
      phoneVoice: voice.phone,
      voiceStages: voice.status,
      fallbackBrain,
      brain,
      talker,
      speechOut: voice.speechOut,
      reader,
      jobs: createJobStore({ persistPath: path.join(vegaDir, 'jobs.json') }),
      hosts: vegaHosts,
      accountChoice,
      vegaHome,
      manager,
      settings: () => settings,
      // The free-tier key only works on Vertex AI, the paid AI Studio key only on AI Studio; the stored key is the user's choice for either.
      getApiKey: geminiKey,
      getVoiceBlockReason: () => (isEnterpriseMode() ? 'Ses kapalı: kurumsal modda ses servisleri kullanılamaz' : null),
      notify,
      geminiUrl: env.VEGA_GEMINI_URL || undefined,
      injectMode: env.VEGA_INJECT_MODE === 'realtimeText' ? 'realtime' : 'clientContent',
      honestyLogPath: path.join(vegaDir, 'honesty.log'),
      napPath: path.join(vegaDir, 'nap.json'),
      napNotesPath: path.join(vegaDir, 'nap-notes.json'),
      auditLogPath,
      alwaysApprovals,
      todayApprovals,
      // Without UI auth on a LAN-exposed server anyone on the network could open the grant.
      isConversationGrantAllowed: () => Boolean(uiAuthController?.enabled) || !isUnsafeUnauthenticatedLanAllowed(env),
      chats,
      mediaDir,
      phoneQueueFile: path.join(vegaDir, 'phone-queue.json'),
      sendPhonePush,
      isAtComputer,
      phoneNoticesFile: path.join(vegaDir, 'phone-notices.json'),
      sessionMarksFile: path.join(vegaDir, 'session-marks.json'),
      platform,
      logger,
    });
  };

  const ensureBroker = async () => {
    if (broker) return broker;
    starting ??= startBroker().then(
      (created) => {
        broker = created;
        if (!stopped) {
          reviewNotices?.start();
          reviewSessions.start();
        }
        return created;
      },
      (error) => {
        starting = null;
        throw error;
      },
    );
    return starting;
  };

  const wsServer = new WebSocketServer({ noServer: true, maxPayload: VEGA_WS_MAX_PAYLOAD_BYTES });

  wsServer.on('connection', async (socket) => {
    // A phone that lost its network says no goodbye; without an answer to a ping its line is cut here.
    let isAlive = true;
    socket.on('pong', () => {
      isAlive = true;
    });
    const heartbeat = setInterval(() => {
      if (!isAlive) socket.terminate();
      else if (socket.readyState === 1) {
        isAlive = false;
        socket.ping();
      }
    }, heartbeatMs);
    socket.on('close', () => clearInterval(heartbeat));
    socket.on('error', () => {});
    // A client says hello as soon as the socket opens, before settings are read and the broker is up.
    const early = [];
    const holdEarly = (data, isBinary) => early.push([data, isBinary]);
    socket.on('message', holdEarly);
    try {
      if (!(await refreshSettings()).enabled) {
        socket.send(JSON.stringify({ type: 'error', message: 'Vega ayarlardan kapalı.' }));
        socket.close(1008, 'vega disabled');
        return;
      }
      const ready = await ensureBroker();
      if (socket.readyState !== socket.OPEN) return;
      ready.attachClient(socket);
      socket.off('message', holdEarly);
      for (const [data, isBinary] of early) socket.emit('message', data, isBinary);
    } catch (error) {
      logger.warn('[vega] connection failed:', error.message);
      socket.close(1011, 'vega unavailable');
    }
  });

  const upgradeHandler = (req, socket, head) => {
    if (parseRequestPathname(req.url) !== VEGA_WS_PATH) return;

    const handleUpgrade = async () => {
      try {
        if (isOpaqueOriginRequest(req)) {
          rejectWebSocketUpgrade(socket, 403, 'Invalid origin');
          return;
        }
        if (!uiAuthController?.enabled && !(await isPasswordlessSocketOriginAllowed(req, isRequestOriginAllowed))) {
          rejectWebSocketUpgrade(socket, 403, 'Invalid origin');
          return;
        }
        if (uiAuthController?.enabled) {
          const sessionToken = await uiAuthController?.ensureSessionToken?.(req, null);
          if (!sessionToken) {
            rejectWebSocketUpgrade(socket, 401, 'UI authentication required');
            return;
          }
          if (!(await isRequestOriginAllowed(req))) {
            rejectWebSocketUpgrade(socket, 403, 'Invalid origin');
            return;
          }
        }
        wsServer.handleUpgrade(req, socket, head, (ws) => {
          wsServer.emit('connection', ws, req);
        });
      } catch {
        rejectWebSocketUpgrade(socket, 500, 'Upgrade failed');
      }
    };

    void handleUpgrade();
  };

  server.on('upgrade', upgradeHandler);

  void refreshSettings()
    .then((current) => (current.enabled && !stopped ? ensureBroker() : null))
    .catch((error) => logger.warn('[vega] broker did not start:', error.message));

  return {
    /** The session a prompt sent through OpenChamber's session.send goes to; the brain's input reaches a job's main session. */
    routeSessionSend: (request) => (routeBrainSend ? routeBrainSend(request) : request.sessionId),
    listAlwaysApprovals: alwaysApprovals.list,
    revokeAlwaysApproval(id) {
      const { id: ruleId, kind, tool, rule, irreversible } = alwaysApprovals.remove(id) ?? {};
      if (ruleId) createApprovalAudit({ logPath: auditLogPath, logger })({ event: 'always_revoked', ruleId, kind, tool, rule, irreversible });
    },
    /** Deletes the conversation history; a running broker also forgets it in memory and tells every client. */
    async clearHistory() {
      const running = broker ?? (await starting?.catch(() => null));
      if (running) await running.clearHistory();
      else {
        openChats().log.clear();
        await clearMedia(mediaDir);
      }
    },
    /** The conversation's files; null while Vega is off. */
    async media() {
      const running = broker ?? (await starting?.catch(() => null));
      return running?.media ?? null;
    },
    /** The videos that wait for the owner's decision; null while Vega is off. Only the phone's routes may decide. */
    async videoReviews() {
      if (!(broker ?? (await starting?.catch(() => null)))) return null;
      return {
        ...reviewSessions,
        async decide(input, device) {
          const board = await reviewSessions.decide(input, device);
          if (input.decision === 'undo') reviewNotices?.known(board, input.story);
          return board;
        },
      };
    },
    /** Settings were saved; the logos of the machines are the ones a client sees at once. */
    async settingsChanged(changedKeys) {
      if (!changedKeys.some((key) => key === 'hostLogos' || key === 'hostLabels')) return;
      await refreshSettings();
      broker?.logosChanged();
    },
    /** The brain's way to the owner's phone; only its own session has it, and only while Vega runs. */
    phone: {
      isAvailable: (sessionId) => Boolean(broker?.phone.isBrain(sessionId)),
      execute: (...args) => broker.phone.execute(...args),
    },
    /** Rebuilds the broker so hosts and the memory folder saved in Settings apply; open calls end and reconnect. */
    async restart() {
      const previous = broker ?? (await starting?.catch(() => null));
      broker = null;
      starting = null;
      reviewNotices?.stop();
      reviewSessions.stop();
      for (const client of wsServer.clients) client.close(1012, 'vega restarting');
      await previous?.stop();
      voice?.close();
      if ((await refreshSettings()).enabled && !stopped) await ensureBroker();
    },
    async stop() {
      stopped = true;
      reviewNotices?.stop();
      reviewSessions.stop();
      server.off('upgrade', upgradeHandler);
      for (const client of wsServer.clients) client.close(1001, 'server shutting down');
      wsServer.close();
      await broker?.stop();
      voice?.close();
    },
  };
}

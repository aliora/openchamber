// APNs (Apple Push Notification service) runtime for the native iOS mobile app.
//
// Device tokens are persisted per UI session (mirrors push-runtime.js). Delivery has two
// modes, chosen at send time:
//   - Direct (when an APNs key is configured): sign an ES256 JWT with Node crypto and send
//     over HTTP/2 ourselves. The key comes from OPENCHAMBER_APNS_*, the config dir's apns/
//     folder (AuthKey_<KEYID>.p8 + apns.json) or settings.apnsConfig.
//   - Relay (fallback without a key): POST tokens + generic text to the central relay, which
//     holds the upstream app's APNs key. OPENCHAMBER_PUSH_RELAY_DISABLED=true turns it off.
// Wired into the same trigger fanout as web push (see runtime.js); the relay carries only
// generic, model-based text (no session content) — see APNS.md.

import { sessionKeyFor, withHashedSessionKeys } from './session-key.js';
import { parsePushKey, sealPushContent } from './push-seal.js';
import {
  getOrCreateRelaySigningKeypair,
  signRelayMessage as signRelayMessageShared,
} from '../relay/signing-key.js';

const APNS_TOKENS_VERSION = 1;
const APNS_HOST_PRODUCTION = 'https://api.push.apple.com';
const APNS_HOST_SANDBOX = 'https://api.sandbox.push.apple.com';
// APNs rejects auth tokens older than 1h; refresh well inside that window.
const JWT_TTL_MS = 50 * 60 * 1000;
// Apple normally answers within half a second. An agent waits for the answer of its notice, so both tries
// together stay within ten seconds.
const APNS_ATTEMPT_TIMEOUT_MS = 5 * 1000;
const APNS_ATTEMPTS = 2;
const DEFAULT_BUNDLE_ID = 'com.agft.openchamber';
const VEGA_APP = 'vega';
const KEY_FILE_PATTERN = /^AuthKey_([A-Z0-9]+)\.p8$/;
const OTHER_USERS_ACCESS = 0o077;
const DEFAULT_RELAY_URL = 'https://api.openchamber.dev/v1/push/send';
const MAX_TOKENS_PER_SESSION = 10;
// APNs reasons that mean the token is permanently invalid → drop it.
const DEAD_TOKEN_REASONS = new Set(['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic']);
const MAX_CLIENT_CONNECTION_ID_LENGTH = 128;

const parseClientConnectionId = (value) => {
  if (typeof value !== 'string') return undefined;
  const id = value.trim();
  return id.length > 0 && id.length <= MAX_CLIENT_CONNECTION_ID_LENGTH ? id : undefined;
};

// The app a token belongs to; tokens without one are the OpenChamber app's.
const parseApp = (value) => (value === VEGA_APP ? VEGA_APP : undefined);

const trimmedEnv = (name) => {
  const value = process.env[name];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
};

// Env vars commonly store the .p8 with literal "\n" sequences; restore real newlines.
const normalizePem = (value) => (typeof value === 'string' ? value.replace(/\\n/g, '\n').trim() : '');

export const createApnsRuntime = (deps) => {
  const {
    fsPromises,
    path,
    crypto,
    http2,
    APNS_TOKENS_FILE_PATH,
    APNS_KEY_DIR,
    readSettingsFromDiskMigrated,
    // Host relay identity keys, shared with the private relay (relay/key-store.js).
    relayKeyStore,
  } = deps;

  let persistLock = Promise.resolve();
  let legacyKeysScrubQueued = false;
  let cachedJwt = null; // { token, issuedAtMs, keyId }
  let cachedRelayKey = null; // { generation, keypair: { privateKey, publicJwk } }
  let warnedUnconfigured = false;
  let warnedVegaUnconfigured = false;
  const warnedOpenKeyFiles = new Set();

  // ---------------------------------------------------------------------------
  // Per-server relay signing identity (ECDSA P-256). Auto-generated + persisted by
  // relay/key-store.js. The relay derives serverId = SHA-256(publicKey), verifies
  // each request's signature, and only delivers to tokens this server registered — so a leaked
  // device token alone can't be used to push. Zero-config: the keypair generates on first use.
  // ---------------------------------------------------------------------------

  // Key access lives in lib/relay/signing-key.js now (shared with the private
  // relay identity — same keypair, same storage, same serverId derivation).
  // Keyed by the store generation: resetting the relay identity mints a new key.
  const getOrCreateRelayKeypair = async () => {
    const generation = relayKeyStore.generation();
    if (cachedRelayKey?.generation === generation) return cachedRelayKey.keypair;
    const keypair = await getOrCreateRelaySigningKeypair({ crypto, relayKeyStore });
    cachedRelayKey = { generation, keypair };
    return keypair;
  };

  const signRelayMessage = (privateKey, message) => signRelayMessageShared({ crypto }, privateKey, message);

  // Trim to the 4 fields the relay's schema accepts (and that feed the serverId hash).
  const relayPublicJwk = (publicJwk) => ({
    kty: publicJwk.kty,
    crv: publicJwk.crv,
    x: publicJwk.x,
    y: publicJwk.y,
  });

  const registerTokenWithRelay = async (token, platform = 'ios') => {
    const delivery = await resolveDelivery();
    if (delivery?.kind !== 'relay') return;
    const { relay } = delivery;
    try {
      const { privateKey, publicJwk } = await getOrCreateRelayKeypair();
      const ts = Date.now();
      // platform is part of the signed message so it can't be tampered en route.
      const sig = signRelayMessage(privateKey, `${ts}.${token}.${platform}`);
      const res = await fetch(relay.registerUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, platform, publicKeyJwk: relayPublicJwk(publicJwk), ts, sig }),
      });
      if (!res.ok) console.warn(`[Push relay] register-token failed status=${res.status}`);
    } catch (error) {
      console.warn('[Push relay] register-token request failed:', error?.message ?? error);
    }
  };

  // ---------------------------------------------------------------------------
  // Token persistence (same shape + write-lock pattern as push-runtime.js)
  // ---------------------------------------------------------------------------

  const emptyStore = () => ({ version: APNS_TOKENS_VERSION, tokensBySession: {} });

  const readTokensFromDisk = async () => {
    try {
      const raw = await fsPromises.readFile(APNS_TOKENS_FILE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || parsed.version !== APNS_TOKENS_VERSION) {
        return emptyStore();
      }
      const stored =
        parsed.tokensBySession && typeof parsed.tokensBySession === 'object' ? parsed.tokensBySession : {};
      const { bySession: tokensBySession, changed } = withHashedSessionKeys(stored);
      if (changed && !legacyKeysScrubQueued) {
        // Rewrite once so raw session tokens leave the disk now, not at the
        // next registration.
        legacyKeysScrubQueued = true;
        void persistTokenUpdate((current) => current).catch((error) => {
          console.warn('Failed to rewrite APNs tokens with hashed session keys:', error);
        });
      }
      return { version: APNS_TOKENS_VERSION, tokensBySession };
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') {
        return emptyStore();
      }
      console.warn('Failed to read APNs tokens file:', error);
      return emptyStore();
    }
  };

  const writeTokensToDisk = async (data) => {
    await fsPromises.mkdir(path.dirname(APNS_TOKENS_FILE_PATH), { recursive: true });
    await fsPromises.writeFile(APNS_TOKENS_FILE_PATH, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  };

  const persistTokenUpdate = async (mutate) => {
    const result = persistLock.then(async () => {
      const current = await readTokensFromDisk();
      const next = mutate({ version: APNS_TOKENS_VERSION, tokensBySession: current.tokensBySession || {} });
      await writeTokensToDisk(next);
      return next;
    });
    // Only this caller sees a failed write; the next registration still writes.
    persistLock = result.catch(() => {});
    return result;
  };

  const normalizeTokens = (record) => {
    if (!Array.isArray(record)) return [];
    return record
      .map((entry) => {
        if (!entry || typeof entry !== 'object') return null;
        const deviceToken = entry.deviceToken;
        if (typeof deviceToken !== 'string' || deviceToken.trim().length === 0) return null;
        return {
          deviceToken: deviceToken.trim(),
          createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : null,
          lastSeenAt: typeof entry.lastSeenAt === 'number' ? entry.lastSeenAt : null,
          userAgent: typeof entry.userAgent === 'string' ? entry.userAgent : undefined,
          // 'ios' (APNs) or 'android' (FCM). Older entries without one are APNs by default.
          platform: entry.platform === 'android' ? 'android' : 'ios',
          // APNs delivery environment for this token. Xcode/dev-signed installs produce
          // sandbox tokens, TestFlight/App Store produce production ones; the client reports
          // which at registration. Older entries without one default to production (matches
          // released builds).
          environment: entry.environment === 'sandbox' ? 'sandbox' : 'production',
          // The device's key for end-to-end sealed text (push-seal.js); absent for
          // apps from before it, which keep getting plain text.
          pushKey: parsePushKey(entry.pushKey) ?? undefined,
          clientConnectionId: parseClientConnectionId(entry.clientConnectionId),
          app: parseApp(entry.app),
        };
      })
      .filter(Boolean);
  };

  // Normalize an incoming platform hint to the two we support; default to APNs/iOS since that
  // was the only registrant before Android/FCM existed.
  const normalizePlatform = (platform) => (platform === 'android' ? 'android' : 'ios');

  const normalizeEnvironment = (environment) => (environment === 'sandbox' ? 'sandbox' : 'production');

  const addOrUpdateApnsToken = async (uiSessionToken, deviceToken, userAgent, platform, environment, pushKey, clientConnectionId, app) => {
    if (!uiSessionToken || typeof deviceToken !== 'string' || deviceToken.trim().length === 0) return;
    const token = deviceToken.trim();
    const sessionKey = sessionKeyFor(uiSessionToken);
    const tokenPlatform = normalizePlatform(platform);
    const tokenEnvironment = normalizeEnvironment(environment);
    const now = Date.now();

    await persistTokenUpdate((current) => {
      // Both apps have the same bundle, so one can replace the other and keep the phone's token: it belongs to
      // the app that registered it last.
      const tokensBySession = Object.fromEntries(Object.entries(current.tokensBySession || {})
        .map(([session, record]) => [session, normalizeTokens(record).filter((entry) => entry.deviceToken !== token || entry.app === parseApp(app))])
        .filter(([, entries]) => entries.length > 0));
      const existing = normalizeTokens(tokensBySession[sessionKey]);
      const filtered = existing.filter((entry) => entry.deviceToken !== token);
      filtered.unshift({
        deviceToken: token,
        createdAt: now,
        lastSeenAt: now,
        userAgent: typeof userAgent === 'string' && userAgent.length > 0 ? userAgent : undefined,
        platform: tokenPlatform,
        environment: tokenEnvironment,
        pushKey: parsePushKey(pushKey) ?? undefined,
        clientConnectionId: parseClientConnectionId(clientConnectionId),
        app: parseApp(app),
      });
      tokensBySession[sessionKey] = filtered.slice(0, MAX_TOKENS_PER_SESSION);
      return { version: APNS_TOKENS_VERSION, tokensBySession };
    });

    // Only this server's own key can send what the Vega app reads.
    if (parseApp(app) === VEGA_APP) return;

    // (Re)bind this token to our server on the relay so only we can push to it. The device
    // re-sends its token on each launch; this is an idempotent upsert relay-side, and binding
    // every time (not just for new tokens) keeps existing tokens bound after a relay/server
    // upgrade rather than silently going unbound. Platform is bound too so the relay routes
    // it to APNs vs FCM.
    await registerTokenWithRelay(token, tokenPlatform);
  };

  const removeApnsToken = async (uiSessionToken, deviceToken) => {
    if (!uiSessionToken || !deviceToken) return;
    const sessionKey = sessionKeyFor(uiSessionToken);
    await persistTokenUpdate((current) => {
      const tokensBySession = { ...(current.tokensBySession || {}) };
      const filtered = normalizeTokens(tokensBySession[sessionKey]).filter(
        (entry) => entry.deviceToken !== deviceToken,
      );
      if (filtered.length === 0) delete tokensBySession[sessionKey];
      else tokensBySession[sessionKey] = filtered;
      return { version: APNS_TOKENS_VERSION, tokensBySession };
    });
  };

  /** With `refusedAt`, a phone that registered after that moment is kept. Resolves to whether a record was removed. */
  const removeApnsTokenFromAllSessions = async (deviceToken, refusedAt = Infinity) => {
    if (!deviceToken) return false;
    let isRemoved = false;
    await persistTokenUpdate((current) => {
      const tokensBySession = { ...(current.tokensBySession || {}) };
      for (const [session, entries] of Object.entries(tokensBySession)) {
        const known = normalizeTokens(entries);
        const filtered = known.filter((entry) => entry.deviceToken !== deviceToken || entry.createdAt > refusedAt);
        if (filtered.length < known.length) isRemoved = true;
        if (filtered.length === 0) delete tokensBySession[session];
        else tokensBySession[session] = filtered;
      }
      return { version: APNS_TOKENS_VERSION, tokensBySession };
    });
    return isRemoved;
  };

  // ---------------------------------------------------------------------------
  // Config (env first, then the apns/ key dir, then settings.apnsConfig)
  // ---------------------------------------------------------------------------

  const readJsonFile = async (filePath) => {
    try {
      const parsed = JSON.parse(await fsPromises.readFile(filePath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  };

  const warnIfOthersCanRead = async (filePath) => {
    if (warnedOpenKeyFiles.has(filePath)) return;
    const stats = await fsPromises.stat(filePath).catch(() => null);
    if (!stats || (stats.mode & OTHER_USERS_ACCESS) === 0) return;
    warnedOpenKeyFiles.add(filePath);
    console.warn(`[APNs] ${filePath} is readable by other users; run chmod 600 on it.`);
  };

  const findKeyFile = async (keyId) => {
    const names = await fsPromises.readdir(APNS_KEY_DIR).catch(() => null);
    if (!names) return null;
    const keyFiles = names
      .map((name) => ({ name, keyId: KEY_FILE_PATTERN.exec(name)?.[1] }))
      .filter((entry) => entry.keyId);
    const match = keyId ? keyFiles.find((entry) => entry.keyId === keyId) : keyFiles.length === 1 ? keyFiles[0] : null;
    return match ? { keyId: match.keyId, filePath: path.join(APNS_KEY_DIR, match.name) } : null;
  };

  const readKeyDirConfig = async () => {
    if (!APNS_KEY_DIR) return null;
    const stored = (await readJsonFile(path.join(APNS_KEY_DIR, 'apns.json'))) ?? {};
    const keyId = typeof stored.keyId === 'string' ? stored.keyId.trim() : null;
    const keyFile = await findKeyFile(keyId);
    if (!keyFile) return stored;
    await warnIfOthersCanRead(keyFile.filePath);
    try {
      const p8 = (await fsPromises.readFile(keyFile.filePath, 'utf8')).trim();
      return { ...stored, keyId: keyFile.keyId, p8 };
    } catch (error) {
      console.warn(`[APNs] Failed to read ${keyFile.filePath}:`, error?.code ?? 'unknown error');
      return stored;
    }
  };

  const readSettingsConfig = async () => {
    try {
      const settings = await readSettingsFromDiskMigrated();
      return settings?.apnsConfig && typeof settings.apnsConfig === 'object' ? settings.apnsConfig : null;
    } catch {
      return null;
    }
  };

  const trimmedField = (source, name) => (typeof source?.[name] === 'string' && source[name].trim().length > 0 ? source[name].trim() : null);

  const resolveApnsConfig = async () => {
    let keyId = trimmedEnv('OPENCHAMBER_APNS_KEY_ID');
    let teamId = trimmedEnv('OPENCHAMBER_APNS_TEAM_ID');
    let bundleId = trimmedEnv('OPENCHAMBER_APNS_BUNDLE_ID');
    let environment = (trimmedEnv('OPENCHAMBER_APNS_ENVIRONMENT') || '').toLowerCase();
    let p8 = normalizePem(process.env.OPENCHAMBER_APNS_P8 || '');

    const p8Path = trimmedEnv('OPENCHAMBER_APNS_P8_PATH');
    if (!p8 && p8Path) {
      await warnIfOthersCanRead(p8Path);
      try {
        p8 = (await fsPromises.readFile(p8Path, 'utf8')).trim();
      } catch (error) {
        console.warn('[APNs] Failed to read OPENCHAMBER_APNS_P8_PATH:', error?.code ?? 'unknown error');
      }
    }

    for (const readSource of [readKeyDirConfig, readSettingsConfig]) {
      if (keyId && teamId && p8) break;
      const stored = await readSource();
      if (!stored) continue;
      keyId = keyId || trimmedField(stored, 'keyId');
      teamId = teamId || trimmedField(stored, 'teamId');
      bundleId = bundleId || trimmedField(stored, 'bundleId');
      environment = environment || (trimmedField(stored, 'environment') || '').toLowerCase();
      if (!p8 && typeof stored.p8 === 'string') p8 = normalizePem(stored.p8);
    }

    if (!keyId || !teamId || !p8) return null;

    return {
      keyId,
      teamId,
      p8,
      bundleId: bundleId || DEFAULT_BUNDLE_ID,
      // Explicit env/settings value forces every send to that environment; when unset (null),
      // each token is delivered to the environment it registered with.
      environment: environment === 'sandbox' ? 'sandbox' : environment === 'production' ? 'production' : null,
    };
  };

  // ---------------------------------------------------------------------------
  // JWT (ES256, JOSE/raw signature) + HTTP/2 send
  // ---------------------------------------------------------------------------

  const signApnsJwt = (config) => {
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: config.keyId })).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({ iss: config.teamId, iat: Math.floor(Date.now() / 1000) }),
    ).toString('base64url');
    const signingInput = `${header}.${claims}`;
    const signature = crypto
      .sign('sha256', Buffer.from(signingInput), { key: config.p8, dsaEncoding: 'ieee-p1363' })
      .toString('base64url');
    return `${signingInput}.${signature}`;
  };

  const getJwt = (config) => {
    const now = Date.now();
    if (cachedJwt && cachedJwt.keyId === config.keyId && now - cachedJwt.issuedAtMs < JWT_TTL_MS) {
      return cachedJwt.token;
    }
    const token = signApnsJwt(config);
    cachedJwt = { token, issuedAtMs: now, keyId: config.keyId };
    return token;
  };

  const buildBody = (payload) => {
    const data = payload && typeof payload.data === 'object' && payload.data ? payload.data : {};
    return JSON.stringify({
      aps: {
        alert: {
          title: typeof payload?.title === 'string' ? payload.title : undefined,
          body: typeof payload?.body === 'string' ? payload.body : undefined,
        },
        badge: Number.isFinite(payload?.badge) && payload.badge >= 0 ? Math.trunc(payload.badge) : undefined,
        sound: payload?.level === 'passive' ? undefined : 'default',
        'interruption-level': payload?.level,
        'thread-id': payload?.threadId ?? (typeof payload?.tag === 'string' ? payload.tag : undefined),
        // Wakes the Notification Service Extension so it can refresh the home/lock-screen
        // widgets (attention count + unread dot) from the push, even when the app is closed.
        // No extra network call — just an extra key on the push we already send.
        'mutable-content': 1,
      },
      ...data,
    });
  };

  /**
   * Resolves to `{}` when Apple accepted the push for this phone, to `{ refusal }` when it said no, and to
   * `{ unanswered }` (why) when it said nothing.
   */
  const sendOne = (client, { deviceToken, apnsId }, body, jwt, config) =>
    new Promise((resolve) => {
      const headers = {
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': config.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-id': apnsId,
        // Dedups like web-push tags; APNs caps it at 64 bytes. A push without a tag still needs one: when only
        // Apple's answer was lost, the second try then replaces the notice on the phone.
        'apns-collapse-id': config.tag ? config.tag.slice(0, 64) : apnsId,
      };

      let req;
      try {
        req = client.request(headers);
      } catch (error) {
        console.warn('[APNs] request open failed:', error?.message ?? error);
        resolve({ unanswered: 'request failed' });
        return;
      }

      let status = 0;
      let responseBody = '';
      req.on('response', (resHeaders) => {
        status = Number(resHeaders[':status']) || 0;
      });
      req.setEncoding('utf8');
      req.on('data', (chunk) => {
        responseBody += chunk;
      });
      req.on('end', async () => {
        // A connection that breaks also ends the request, with no answer in it.
        if (status === 0) {
          resolve({ unanswered: 'request failed' });
          return;
        }
        if (status === 200) {
          resolve({});
          return;
        }
        let reason = '';
        let refusedAt;
        try {
          const answer = JSON.parse(responseBody);
          reason = answer?.reason || '';
          // iOS gives the same address back when notices are allowed again; Apple's date is then the older one.
          if (Number.isFinite(answer?.timestamp)) refusedAt = answer.timestamp;
        } catch {
          // non-JSON error body
        }
        const isDead = status === 410 || DEAD_TOKEN_REASONS.has(reason);
        const isForgotten = isDead && await removeApnsTokenFromAllSessions(deviceToken, refusedAt);
        const since = refusedAt === undefined ? '' : ` since=${new Date(refusedAt).toISOString()}`;
        console.warn(`[APNs] push refused status=${status} reason=${reason || 'unknown'} environment=${config.environment}${since}${isForgotten ? '; phone forgotten' : ''}`);
        resolve({ refusal: `${status} ${reason || 'unknown'}` });
      });
      req.on('error', (error) => {
        console.warn('[APNs] request error:', error?.message ?? error);
        resolve({ unanswered: 'request failed' });
      });
      req.on('close', () => {
        if (status === 0) resolve({ unanswered: 'request failed' });
      });
      req.end(body);
    });

  /** One try over a connection of its own. Resolves to what became of each push, in order (see `sendOne`). */
  const sendOverOneConnection = (host, pushes, body, jwt, config) =>
    new Promise((resolve) => {
      const outcomes = pushes.map(() => null);
      let client;
      try {
        client = http2.connect(host);
      } catch (error) {
        console.warn('[APNs] connect failed:', error?.message ?? error);
        resolve(outcomes.map(() => ({ unanswered: 'Apple unreachable' })));
        return;
      }

      let isConnected = false;
      let settled = false;
      const finish = (unanswered) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        try {
          client.close();
        } catch {
          // ignore close errors
        }
        resolve(outcomes.map((outcome) => outcome ?? { unanswered }));
      };
      const timeout = setTimeout(() => {
        console.warn(`[APNs] no answer from Apple in time (${isConnected ? 'connected' : 'never connected'})`);
        finish('no answer in time');
        client.destroy();
      }, APNS_ATTEMPT_TIMEOUT_MS);
      client.on('connect', () => {
        isConnected = true;
      });
      client.on('error', (error) => {
        console.warn('[APNs] session error:', error?.message ?? error);
        finish('Apple unreachable');
      });
      Promise.all(pushes.map(async (push, index) => {
        const outcome = await sendOne(client, push, body, jwt, config);
        // A broken connection ends its requests first and names its own error right after.
        if (outcome.unanswered) await new Promise((next) => setImmediate(next));
        if (!settled) outcomes[index] = outcome;
      })).finally(() => finish('request failed'));
    });

  // Relay mode (fallback without a key): the upstream app's APNs key lives in the central
  // relay, not on each user's server. The server just POSTs device tokens + generic text; the
  // relay signs + sends and reports which tokens to drop. It can only reach the upstream
  // bundle, so a configured key always wins (direct mode below).
  const resolveDelivery = async () => {
    const config = await resolveApnsConfig();
    if (config) return { kind: 'direct', config };
    const relay = resolveRelayConfig();
    if (relay) return { kind: 'relay', relay };
    if (!warnedUnconfigured) {
      warnedUnconfigured = true;
      console.warn(
        `[APNs] Relay disabled and no APNs key; put AuthKey_<KEYID>.p8 and apns.json in ${APNS_KEY_DIR || 'the OpenChamber config apns/ directory'} or set OPENCHAMBER_APNS_KEY_ID / OPENCHAMBER_APNS_TEAM_ID / OPENCHAMBER_APNS_P8.`,
      );
    }
    return null;
  };

  const resolveRelayConfig = () => {
    if (trimmedEnv('OPENCHAMBER_PUSH_RELAY_DISABLED') === 'true') return null;
    const url = trimmedEnv('OPENCHAMBER_PUSH_RELAY_URL') || DEFAULT_RELAY_URL;
    const override = (trimmedEnv('OPENCHAMBER_APNS_ENVIRONMENT') || '').toLowerCase();
    return {
      url,
      registerUrl: url.replace(/\/send$/, '/register-token'),
      // Explicit OPENCHAMBER_APNS_ENVIRONMENT forces every send to that environment; when
      // unset (null), each token is delivered to the environment it registered with.
      environment: override === 'sandbox' ? 'sandbox' : override === 'production' ? 'production' : null,
    };
  };

  const sendViaRelay = async (deviceTokens, payload, relay, environment) => {
    const tokens = deviceTokens.slice(0, 100);
    const title = typeof payload?.title === 'string' && payload.title.length > 0 ? payload.title : 'OpenChamber';
    const { privateKey, publicJwk } = await getOrCreateRelayKeypair();
    const ts = Date.now();
    // Sign over the same canonical form the relay verifies: ts.sortedTokens.title.
    const sig = signRelayMessage(privateKey, `${ts}.${[...tokens].sort().join(',')}.${title}`);
    const requestBody = JSON.stringify({
      tokens,
      title,
      body: typeof payload?.body === 'string' ? payload.body : '',
      badge: Number.isFinite(payload?.badge) && payload.badge >= 0 ? Math.trunc(payload.badge) : undefined,
      collapseId: typeof payload?.tag === 'string' ? payload.tag.slice(0, 64) : undefined,
      env: environment,
      data: payload?.data && typeof payload.data === 'object' ? payload.data : undefined,
      publicKeyJwk: relayPublicJwk(publicJwk),
      ts,
      sig,
    });
    try {
      const res = await fetch(relay.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: requestBody,
      });
      if (!res.ok) {
        console.warn(`[APNs relay] send failed status=${res.status}`);
        return;
      }
      const data = await res.json().catch(() => null);
      const results = Array.isArray(data?.results) ? data.results : [];
      for (const result of results) {
        if (result && result.drop === true && typeof result.token === 'string') {
          await removeApnsTokenFromAllSessions(result.token);
        }
      }
    } catch (error) {
      console.warn('[APNs relay] request failed:', error?.message ?? error);
    }
  };

  /**
   * Resolves to the number of phones Apple accepted the push for, and why it did not take the others. A push
   * Apple left without an answer goes out once more, with the same ids over a new connection.
   */
  const sendViaDirectApns = async (tokenGroups, payload, config) => {
    let accepted = 0;
    const refusals = [];
    const jwt = getJwt(config);
    const body = buildBody(payload);
    const tag = typeof payload?.tag === 'string' ? payload.tag : undefined;

    // One HTTP/2 session per APNs environment; a sandbox token sent to the production host
    // (or vice versa) gets BadDeviceToken and would be wrongly dropped as dead.
    for (const [registeredEnvironment, deviceTokens] of tokenGroups) {
      const environment = config.environment ?? registeredEnvironment;
      const host = environment === 'sandbox' ? APNS_HOST_SANDBOX : APNS_HOST_PRODUCTION;
      let pushes = deviceTokens.map((deviceToken) => ({ deviceToken, apnsId: crypto.randomUUID() }));
      for (let attempt = 1; pushes.length > 0; attempt += 1) {
        const outcomes = await sendOverOneConnection(host, pushes, body, jwt, { ...config, tag, environment });
        const isLast = attempt === APNS_ATTEMPTS;
        for (const { refusal, unanswered } of outcomes) {
          if (refusal) refusals.push(refusal);
          else if (!unanswered) accepted += 1;
          else if (isLast) refusals.push(unanswered);
        }
        pushes = isLast ? [] : pushes.filter((_, index) => outcomes[index].unanswered);
        if (pushes.length > 0) console.warn(`[APNs] sending ${pushes.length} unanswered push(es) once more`);
      }
    }
    return { accepted, refusals };
  };

  // NOT gated on UI visibility (unlike web push). A backgrounded WKWebView can't reliably
  // report "hidden" before iOS suspends it, so a visibility gate wrongly suppressed
  // background push for short responses. Instead we always send, and rely on iOS to NOT
  // display the alert while the app is foreground (presentationOptions: [] in
  // capacitor.config) — so there is no notification when the app is active, with no race.
  // `sealed` is the `{ title, body }` a phone with a key shows; without it the
  // phone opens the same text an app without a key gets in the clear.
  const sendApnsToAllUiSessions = async ({ sealed, ...payload } = {}, _options = {}) => {
    const sealedContent = sealed ?? { title: payload.title, body: payload.body };
    const store = await readTokensFromDisk();
    // Tokens are grouped by their registered APNs environment so each batch goes to the
    // endpoint that actually knows the token (Xcode builds → sandbox, TestFlight/App Store
    // → production). Mixing them gets BadDeviceToken and the token wrongly dropped as dead.
    const tokensByEnvironment = new Map();
    // Devices that gave a push key get their text sealed for them alone, and
    // devices that named their connection to this server get that name back,
    // so each is its own send; the rest share one batch per environment.
    const ownPayloadDevices = [];
    const seen = new Set();
    for (const record of Object.values(store.tokensBySession || {})) {
      for (const entry of normalizeTokens(record)) {
        if (entry.app === VEGA_APP || seen.has(entry.deviceToken)) continue;
        seen.add(entry.deviceToken);
        if (entry.pushKey || entry.clientConnectionId) {
          ownPayloadDevices.push(entry);
          continue;
        }
        const group = tokensByEnvironment.get(entry.environment) || [];
        group.push(entry.deviceToken);
        tokensByEnvironment.set(entry.environment, group);
      }
    }
    if (seen.size === 0) return;

    const delivery = await resolveDelivery();
    if (!delivery) return;
    if (delivery.kind === 'relay') {
      const { relay } = delivery;
      for (const [environment, deviceTokens] of tokensByEnvironment) {
        await sendViaRelay(deviceTokens, payload, relay, relay.environment ?? environment);
      }
      for (const entry of ownPayloadDevices) {
        await sendViaRelay([entry.deviceToken], devicePayloadFor(payload, sealedContent, entry), relay, relay.environment ?? entry.environment);
      }
      return;
    }
    await sendViaDirectApns(tokensByEnvironment, payload, delivery.config);
    for (const entry of ownPayloadDevices) {
      await sendViaDirectApns(new Map([[entry.environment, [entry.deviceToken]]]), devicePayloadFor(payload, sealedContent, entry), delivery.config);
    }
  };

  /**
   * One notice to every phone with the Vega app. `payload` is what Apple may read; `sealed`
   * (`{ title, body, data }`) goes only to phones that gave a key. Needs this server's own APNs key.
   * Resolves to `{ accepted, refusals }`: the number of phones Apple accepted it for, and why each other one got none.
   */
  const sendApnsToVegaApps = async ({ sealed, ...payload }) => {
    const store = await readTokensFromDisk();
    const devices = new Map();
    for (const record of Object.values(store.tokensBySession || {})) {
      for (const entry of normalizeTokens(record)) {
        if (entry.app === VEGA_APP && !devices.has(entry.deviceToken)) devices.set(entry.deviceToken, entry);
      }
    }
    if (devices.size === 0) return { accepted: 0, refusals: [] };
    const config = await resolveApnsConfig();
    if (!config) {
      if (!warnedVegaUnconfigured) {
        warnedVegaUnconfigured = true;
        console.warn(`[APNs] Vega notices need an APNs key in ${APNS_KEY_DIR || 'the OpenChamber config apns/ directory'}; the push relay cannot reach the Vega app.`);
      }
      return { accepted: 0, refusals: ['no APNs key'] };
    }
    const results = await Promise.all([...devices.values()].map((entry) => sendViaDirectApns(
      new Map([[entry.environment, [entry.deviceToken]]]),
      entry.pushKey ? { ...payload, data: { enc: sealPushContent(entry.pushKey, sealed) } } : payload,
      config,
    )));
    return {
      accepted: results.reduce((total, { accepted }) => total + accepted, 0),
      refusals: results.flatMap(({ refusals }) => refusals),
    };
  };

  // What the relay and the push service see for a device with a key: the
  // generic scenario title and an empty body, with the real title and body
  // sealed in `data.enc` for the phone to open.
  const sealedPayloadFor = (payload, content, pushKey) => ({
    ...payload,
    body: '',
    data: {
      ...(payload?.data && typeof payload.data === 'object' ? payload.data : {}),
      enc: sealPushContent(pushKey, { title: content.title, body: content.body }),
    },
  });

  const devicePayloadFor = (payload, content, entry) => {
    const devicePayload = entry.pushKey ? sealedPayloadFor(payload, content, entry.pushKey) : payload;
    if (!entry.clientConnectionId) return devicePayload;
    return {
      ...devicePayload,
      data: {
        ...(devicePayload?.data && typeof devicePayload.data === 'object' ? devicePayload.data : {}),
        cid: entry.clientConnectionId,
      },
    };
  };

  return {
    addOrUpdateApnsToken,
    removeApnsToken,
    removeApnsTokenFromAllSessions,
    sendApnsToAllUiSessions,
    sendApnsToVegaApps,
    resolveApnsConfig,
    // exposed for tests
    signApnsJwt,
  };
};

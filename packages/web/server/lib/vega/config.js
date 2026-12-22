import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { clearGeminiKey, keyChanges, readVoiceKey, writeGeminiKey } from '../tts/voice-keys.js';
import { LOCAL_HOST_ID, readVegaHosts } from './hosts.js';
import { MASK, maskSecrets } from './secret-mask.js';

const HOSTS_FILE = 'vega-hosts.json';
const MAX_HOSTS = 20;
const MAX_READ_ROOTS = 20;
// Fewer characters than this and the last four say too much about the whole.
const MIN_SECRET_FOR_HINT = 12;
const SECRET_HINT_CHARS = 4;
const TEST_TIMEOUT_MS = 8000;
const PREVIEW_TIMEOUT_MS = 15000;
const PREVIEW_LINE = 'Merhaba, ben Vega. Sesim böyle duyulur.';
const PREVIEW_SAMPLE_RATE = 24000;
// Ten seconds of 16-bit mono: the line is short, more would mean the model kept talking.
const PREVIEW_MAX_BYTES = PREVIEW_SAMPLE_RATE * 2 * 10;
/** A Gemini Live prebuilt voice name such as Sulafat or Aoede. */
export const LIVE_VOICE_NAME = /^[A-Za-z]{2,32}$/;
const ENV_KEY_BY_ENDPOINT = { vertex: 'GEMINI_VERTEX_API_KEY', aistudio: 'GEMINI_API_KEY' };

const hostInput = z
  .object({
    id: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/).refine((id) => id !== LOCAL_HOST_ID, 'local is this server'),
    label: z.string().trim().max(80).optional(),
    url: z.string().trim().max(2048).regex(/^https?:\/\/[^\s]+$/).transform((url) => url.replace(/\/+$/, '')),
    // Absent keeps the stored token while the url stays the same; only `clearToken` removes it, never an empty value.
    token: z.string().trim().min(1).max(4096).optional(),
    clearToken: z.literal(true).optional(),
    readRoots: z.array(z.string().trim().min(1).max(1024)).max(MAX_READ_ROOTS).optional(),
  })
  .strict()
  .refine(({ token, clearToken }) => token === undefined || !clearToken, 'a token cannot be set and cleared at once');
const patchSchema = z
  .object({
    // An empty key is refused rather than taken as removal; removing it is asked for by name in `clear`.
    geminiKey: z.string().trim().min(1).max(1024).optional(),
    clear: z.array(z.literal('geminiKey')).optional(),
    hosts: z
      .array(hostInput)
      .max(MAX_HOSTS)
      .refine((hosts) => new Set(hosts.map((host) => host.id)).size === hosts.length, 'host ids must differ')
      .optional(),
  })
  .strict()
  .refine(({ geminiKey, clear = [] }) => geminiKey === undefined || clear.length === 0, 'geminiKey cannot be set and cleared at once');

/** Whether a secret is set and, when it is long enough, its last four characters: never more. */
export const describeSecret = (secret) => ({
  set: Boolean(secret),
  last4: secret && secret.length >= MIN_SECRET_FOR_HINT ? secret.slice(-SECRET_HINT_CHARS) : null,
});

/** Masks known key formats and, word for word, the secrets the caller knows about. */
export const maskWith = (text, secrets = []) =>
  secrets.filter(Boolean).reduce((masked, secret) => masked.split(secret).join(MASK), maskSecrets(text));

/** The key Vega uses now: the one typed in Settings, else the server environment's for the chosen endpoint. */
export function resolveGeminiKey(endpoint, env = process.env) {
  const stored = readVoiceKey('gemini');
  if (stored) return { key: stored, source: 'stored' };
  const envName = ENV_KEY_BY_ENDPOINT[endpoint];
  return env[envName] ? { key: env[envName], source: 'env', envName } : { key: undefined, source: null, envName };
}

const hostsFile = (dataDir) => path.join(dataDir, HOSTS_FILE);

/** What Settings shows: every entry Vega reads from a file or the environment, secrets reduced to set and last four. */
export async function describeVegaConfig({ dataDir, endpoint, env = process.env }) {
  const gemini = resolveGeminiKey(endpoint, env);
  let hosts = [];
  let hostsError = null;
  try {
    hosts = await readVegaHosts(dataDir);
  } catch (error) {
    hostsError = maskSecrets(error.message);
  }
  return {
    geminiKey: { ...describeSecret(gemini.key), source: gemini.source, envName: gemini.envName ?? null },
    hosts: hosts.map(({ id, label, url, token, readRoots }) => ({
      id,
      label,
      url,
      readRoots: readRoots ?? [],
      token: describeSecret(token),
    })),
    hostsError,
  };
}

const writeHosts = (dataDir, hosts) => {
  const file = hostsFile(dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(hosts, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, file);
};

const mergeHosts = (stored, wanted) => {
  const before = new Map(stored.map((host) => [host.id, host]));
  return wanted.map(({ token, clearToken, readRoots, label, ...host }) => {
    const previous = before.get(host.id);
    // A token goes only to the url it was typed for: moving the url without retyping it drops the token.
    const kept = token ?? (clearToken || previous?.url !== host.url ? undefined : previous?.token);
    return {
      ...host,
      label: label || host.id,
      ...(kept ? { token: kept } : {}),
      ...(readRoots?.length ? { readRoots } : {}),
    };
  });
};

/** Which host tokens a save set or dropped, by host id, for the key log; never the tokens. */
const hostTokenChanges = (stored, next) => {
  const before = new Map(stored.map((host) => [host.id, host.token]));
  const after = new Map(next.map((host) => [host.id, host.token]));
  const set = [...after].filter(([id, token]) => token && token !== before.get(id)).map(([id]) => `host-token:${id}`);
  const cleared = [...before].filter(([id, token]) => token && !after.get(id)).map(([id]) => `host-token:${id}`);
  return keyChanges(set, cleared);
};

/**
 * Applies a patch from Settings. Throws on a malformed patch, or when `checkKey` refuses the new Gemini key, before
 * anything is written.
 */
export async function updateVegaConfig({ dataDir, body, checkKey }) {
  const patch = patchSchema.parse(body);
  if (patch.geminiKey !== undefined) await checkKey?.(patch.geminiKey);
  let tokenChanges = [];
  if (patch.hosts) {
    // A file that does not parse may still hold tokens: saving over it would lose them unseen.
    const stored = await readVegaHosts(dataDir).catch(() => {
      throw new Error('vega-hosts.json is unreadable; fix or remove it before saving hosts');
    });
    const next = mergeHosts(stored, patch.hosts);
    writeHosts(dataDir, next);
    tokenChanges = hostTokenChanges(stored, next);
  }
  if (patch.geminiKey !== undefined) writeGeminiKey(patch.geminiKey);
  if (patch.clear?.length) clearGeminiKey();
  const keySet = patch.geminiKey !== undefined ? ['gemini'] : [];
  const keyCleared = patch.clear?.length ? ['gemini'] : [];
  return { needsReconnect: Boolean(patch.hosts), keyChanges: [...keyChanges(keySet, keyCleared), ...tokenChanges] };
}

const openLive = ({ createGemini, key, geminiUrl, settings, voiceName = settings.voice, systemInstruction, timeoutMs }) =>
  createGemini({
    apiKey: key,
    url: geminiUrl,
    endpoint: settings.geminiEndpoint,
    model: settings.model,
    vertexProject: settings.vertexProject,
    vertexRegion: settings.vertexRegion,
    voiceName,
    systemInstruction,
    tools: [],
    setupTimeoutMs: timeoutMs,
  });

/** One Gemini Live setup handshake with the key and settings Vega would use, closed as soon as it is accepted. */
/** Tries the saved key, or `candidate` when one is given, without storing anything. */
export async function testGemini({ settings, env = process.env, createGemini, geminiUrl, candidate, timeoutMs = TEST_TIMEOUT_MS }) {
  const key = candidate ?? resolveGeminiKey(settings.geminiEndpoint, env).key;
  if (!key) return { ok: false, error: 'no Gemini key' };
  const session = openLive({ createGemini, key, geminiUrl, settings, systemInstruction: 'Connection test.', timeoutMs });
  try {
    await session.connect();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: maskWith(error?.message ?? 'connection failed', [key]) };
  } finally {
    session.close();
  }
}

/** Whether a remote host answers and takes its token, through the same session check its own clients use. */
export async function testHost({ dataDir, hostId, fetchImpl = fetch, timeoutMs = TEST_TIMEOUT_MS }) {
  const host = (await readVegaHosts(dataDir)).find((entry) => entry.id === hostId);
  if (!host) return { ok: false, error: 'unknown host' };
  try {
    const response = await fetchImpl(`${host.url}/auth/session`, {
      headers: { Accept: 'application/json', ...(host.token ? { Authorization: `Bearer ${host.token}` } : {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) return { ok: true };
    return { ok: false, error: response.status === 401 ? 'host refused the token' : `host answered ${response.status}` };
  } catch (error) {
    return { ok: false, error: maskWith(error?.message ?? 'host unreachable', [host.token]) };
  }
}

const wavFromPcm16 = (pcm, sampleRate) => {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
};

/** One short line spoken by Gemini Live in `voice`, with the saved key and endpoint, as a WAV file. */
export async function previewVoice({ settings, voice, env = process.env, createGemini, geminiUrl, timeoutMs = PREVIEW_TIMEOUT_MS }) {
  if (!LIVE_VOICE_NAME.test(String(voice ?? ''))) return { ok: false, error: 'unknown voice' };
  const { key } = resolveGeminiKey(settings.geminiEndpoint, env);
  if (!key) return { ok: false, error: 'no Gemini key' };
  const session = openLive({
    createGemini,
    key,
    geminiUrl,
    settings,
    voiceName: voice,
    systemInstruction: 'Read the quoted line aloud exactly as written, in Turkish, and say nothing else.',
    timeoutMs,
  });
  try {
    await session.connect();
    const pcm = await new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      const timer = setTimeout(() => reject(new Error('voice preview timed out')), timeoutMs);
      session.on('audio', (chunk) => {
        if (size >= PREVIEW_MAX_BYTES) return;
        chunks.push(chunk);
        size += chunk.length;
      });
      session.on('turnComplete', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks));
      });
      session.on('closed', ({ code, reason }) => {
        clearTimeout(timer);
        reject(new Error(`Gemini Live closed (${code}): ${reason}`));
      });
      try {
        session.sendText(`"${PREVIEW_LINE}"`);
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
    return pcm.length ? { ok: true, wav: wavFromPcm16(pcm, PREVIEW_SAMPLE_RATE) } : { ok: false, error: 'no audio' };
  } catch (error) {
    return { ok: false, error: maskWith(error?.message ?? 'voice preview failed', [key]) };
  } finally {
    session.close();
  }
}

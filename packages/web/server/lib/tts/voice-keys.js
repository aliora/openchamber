import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

/**
 * API keys for voice services the user typed in Settings: OpenAI read-aloud,
 * a custom OpenAI-compatible speech server, a custom transcription server,
 * ElevenLabs transcription, and Gemini Live for Vega. They live here, mode 0600, like every other credential the server
 * keeps; browsers hold only whether each one is set. Routes fill a request's
 * key from here, so a key never travels with a request from the UI.
 */
const VOICE_KEY_KINDS = ['openai', 'openaiCompatible', 'stt', 'elevenlabs', 'gemini'];

const storedKey = z.string().trim().min(1).max(1024);
const storedKeysSchema = z.object({
  openai: storedKey.optional().catch(undefined),
  openaiCompatible: storedKey.optional().catch(undefined),
  stt: storedKey.optional().catch(undefined),
  elevenlabs: storedKey.optional().catch(undefined),
  gemini: storedKey.optional().catch(undefined),
});
const PATCH_KINDS = ['openai', 'openaiCompatible', 'stt', 'elevenlabs'];
// A string sets the key, a kind named in `clear` removes it, an absent kind stays as is. An empty value is refused:
// it once removed a key nobody meant to remove.
// Vega's Gemini key is changed only through `PUT /api/vega/config`, which refuses Vega's own requests.
const patchSchema = z
  .object({
    openai: storedKey.optional(),
    openaiCompatible: storedKey.optional(),
    stt: storedKey.optional(),
    elevenlabs: storedKey.optional(),
    clear: z.array(z.enum(PATCH_KINDS)).optional(),
  })
  .strict()
  .refine(({ clear = [], ...set }) => clear.every((kind) => set[kind] === undefined), 'a key cannot be set and cleared at once');

const resolveDataDir = () => (process.env.OPENCHAMBER_DATA_DIR
  ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
  : path.join(os.homedir(), '.config', 'openchamber'));

const voiceKeysPath = () => path.join(resolveDataDir(), 'voice-keys.json');

const readStoredKeys = () => {
  let raw;
  try {
    raw = fs.readFileSync(voiceKeysPath(), 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.warn('[voice] voice-keys.json is unreadable:', error?.message ?? error);
    }
    return {};
  }
  try {
    return storedKeysSchema.parse(JSON.parse(raw));
  } catch (error) {
    console.warn('[voice] voice-keys.json is malformed:', error?.message ?? error);
    return {};
  }
};

/** The stored key for one kind, or undefined. */
export const readVoiceKey = (kind) => readStoredKeys()[kind];

/** Which kinds have a key; never the keys themselves. */
export const describeVoiceKeys = () => {
  const keys = readStoredKeys();
  return Object.fromEntries(VOICE_KEY_KINDS.map((kind) => [kind, Boolean(keys[kind])]));
};

const writeStoredKeys = (patch) => {
  const next = { ...readStoredKeys() };
  for (const [kind, value] of Object.entries(patch)) {
    if (value) next[kind] = value;
    else delete next[kind];
  }
  const filePath = voiceKeysPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
  return describeVoiceKeys();
};

/** The kinds a patch sets and clears, for the log line each change leaves. */
export const keyChanges = (set, clear) => [
  ...set.map((kind) => ({ kind, action: 'set' })),
  ...clear.map((kind) => ({ kind, action: 'clear' })),
];

/**
 * Apply a patch from `/api/voice/keys`: answers the new state and what changed.
 * Throws on a malformed patch before anything is written.
 */
export const updateVoiceKeys = (body) => {
  const { clear = [], ...set } = patchSchema.parse(body);
  const state = writeStoredKeys({ ...set, ...Object.fromEntries(clear.map((kind) => [kind, null])) });
  return { state, changes: keyChanges(Object.keys(set), clear) };
};

/** Store Vega's Gemini key; an empty value throws. */
export const writeGeminiKey = (value) => writeStoredKeys({ gemini: storedKey.parse(value) });

/** Remove Vega's Gemini key. */
export const clearGeminiKey = () => writeStoredKeys({ gemini: null });

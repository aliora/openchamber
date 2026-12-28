import { z } from 'zod';

import { DEFAULT_STT_HINTS, STT_FALLBACK_ENGINES, STT_PRIMARY_ENGINES } from './stt.js';

const stringList = z.array(z.string().max(80)).max(20).catch([]);
// The project and region go into the Vertex hostname and model path, so only Google Cloud id characters pass.
const cloudId = z.string().regex(/^[a-z0-9-]{1,63}$/);

// OpenChamber's own settings; the client that draws a logo knows which ones exist.
const textByKey = z.record(z.string(), z.string().max(128).catch('')).catch({}).default({});

const ELEVENLABS_VOICE_ID = /^[A-Za-z0-9]{8,64}$/;
// One of the voices every ElevenLabs plan may use, the free one included.
const DEFAULT_ELEVENLABS_VOICE = 'EXAVITQu4vr4xnSDxMaL';

// Sanitizing on write belongs to the settings registry; this read side only fills defaults and drops
// values of the wrong shape, so a bad entry falls back to its default instead of breaking the broker.
const vegaSettingsSchema = z.object({
  vegaEnabled: z.boolean().catch(false).default(false),
  vegaDefaultHostId: z.string().min(1).catch('local').default('local'),
  vegaVoice: z.string().min(1).catch('Sulafat').default('Sulafat'),
  vegaModel: z.string().min(1).catch('gemini-3.8-live').default('gemini-3.8-live'),
  vegaGeminiEndpoint: z.enum(['vertex', 'aistudio']).catch('vertex').default('vertex'),
  vegaVertexProject: cloudId.catch('').default(''),
  vegaVertexRegion: cloudId.catch('us-central1').default('us-central1'),
  vegaEndOfSpeechMs: z.union([z.literal(300), z.literal(500), z.literal(700)]).catch(500).default(500),
  vegaSilenceTimeoutSec: z.number().min(15).max(600).catch(60).default(60),
  vegaCriticalPatterns: stringList.default([]),
  vegaVoiceApprovable: stringList.default([]),
  vegaKnownNames: z.array(z.string().max(60)).max(40).catch([]).default([]),
  vegaVaultDir: z.string().min(1).optional().catch(undefined),
  vegaVoiceEngine: z.enum(['auto', 'gemini', 'fallback']).catch('auto').default('auto'),
  vegaElevenVoice: z.string().regex(ELEVENLABS_VOICE_ID).catch(DEFAULT_ELEVENLABS_VOICE).default(DEFAULT_ELEVENLABS_VOICE),
  vegaFallbackVoice: z.string().min(1).max(80).catch('Yelda').default('Yelda'),
  vegaBrainModel: z.enum(['opus', 'sonnet']).catch('opus').default('opus'),
  vegaTalkerModel: z.enum(['sonnet', 'haiku']).catch('sonnet').default('sonnet'),
  vegaSttPrimary: z.enum(STT_PRIMARY_ENGINES).catch('gemini-3.5-flash').default('gemini-3.5-flash'),
  vegaSttFallback: z.enum(STT_FALLBACK_ENGINES).catch('whisper-base').default('whisper-base'),
  vegaSttHints: z.array(z.string().max(80)).max(20).catch(DEFAULT_STT_HINTS).default(DEFAULT_STT_HINTS),
  hostLogos: textByKey,
  hostLabels: textByKey,
});

export function readVegaSettings(settings) {
  const parsed = vegaSettingsSchema.parse(settings ?? {});
  return {
    enabled: parsed.vegaEnabled,
    defaultHostId: parsed.vegaDefaultHostId,
    voice: parsed.vegaVoice,
    model: parsed.vegaModel,
    geminiEndpoint: parsed.vegaGeminiEndpoint,
    vertexProject: parsed.vegaVertexProject,
    vertexRegion: parsed.vegaVertexRegion,
    endOfSpeechMs: parsed.vegaEndOfSpeechMs,
    silenceTimeoutSec: parsed.vegaSilenceTimeoutSec,
    criticalPatterns: parsed.vegaCriticalPatterns,
    voiceApprovable: parsed.vegaVoiceApprovable,
    vaultDir: parsed.vegaVaultDir,
    voiceEngine: parsed.vegaVoiceEngine,
    elevenVoice: parsed.vegaElevenVoice,
    fallbackVoice: parsed.vegaFallbackVoice,
    brainModel: parsed.vegaBrainModel,
    talkerModel: parsed.vegaTalkerModel,
    sttPrimary: parsed.vegaSttPrimary,
    sttFallback: parsed.vegaSttFallback,
    sttHints: parsed.vegaSttHints,
    knownNames: parsed.vegaKnownNames,
    hostLogos: parsed.hostLogos,
    hostLabels: parsed.hostLabels,
  };
}

export const VEGA_SILENCE_TIMEOUT_MIN_SEC = 15;
export const VEGA_SILENCE_TIMEOUT_MAX_SEC = 600;
const VEGA_PATTERNS_MAX = 20;
const VEGA_PATTERN_MAX_LENGTH = 80;
const VEGA_KNOWN_NAMES_MAX = 40;
const VEGA_KNOWN_NAME_MAX_LENGTH = 60;

export const VEGA_VOICE_ENGINES = ['auto', 'gemini', 'fallback'] as const;
export type VegaVoiceEngineSetting = (typeof VEGA_VOICE_ENGINES)[number];

export const VEGA_BRAIN_MODELS = ['opus', 'sonnet'] as const;
export type VegaBrainModel = (typeof VEGA_BRAIN_MODELS)[number];

export const VEGA_TALKER_MODELS = ['sonnet', 'haiku'] as const;

export const VEGA_STT_PRIMARY_ENGINES = ['gemini-3.5-flash', 'gemini-3.8-flash', 'whisper-base', 'whisper-turbo'] as const;
export type VegaSttPrimary = (typeof VEGA_STT_PRIMARY_ENGINES)[number];

export const VEGA_STT_FALLBACK_ENGINES = ['whisper-base', 'text'] as const;
export type VegaSttFallback = (typeof VEGA_STT_FALLBACK_ENGINES)[number];

// The dictation catalog id each local engine runs on; Google engines have none.
export const VEGA_STT_LOCAL_MODELS: Partial<Record<VegaSttPrimary | VegaSttFallback, string>> = {
  'whisper-base': 'whisper-base-int8',
  'whisper-turbo': 'whisper-turbo-int8',
};

type VegaSttLocalEngine = keyof typeof VEGA_STT_LOCAL_MODELS & VegaSttPrimary;

/** The chosen hearing engines that run on this host, each listed once. */
export const localHearingEngines = (primary: VegaSttPrimary, fallback: VegaSttFallback): VegaSttLocalEngine[] =>
  [...new Set([primary, fallback])].filter((engine): engine is VegaSttLocalEngine => engine in VEGA_STT_LOCAL_MODELS);

export const VEGA_DEFAULT_STT_HINTS = ['Vega', 'Gate', 'Zone', 'Lens', 'OpenChamber', 'Opus', 'Sonnet', 'Haiku', 'Gemini', 'Pi5', 'MSI', 'Visiosoft'];

export const VEGA_GEMINI_ENDPOINTS = ['vertex', 'aistudio'] as const;
export type VegaGeminiEndpoint = (typeof VEGA_GEMINI_ENDPOINTS)[number];

// The live models each endpoint serves; Vertex has no gemini-4-live.
export const VEGA_MODELS_BY_ENDPOINT = {
  vertex: ['gemini-3.8-live', 'gemini-live-2.5-flash-native-audio'],
  aistudio: ['gemini-4-live', 'gemini-3.8-live'],
} as const satisfies Record<VegaGeminiEndpoint, readonly string[]>;

export const VEGA_END_OF_SPEECH_MS = ['300', '500', '700'] as const;
export type VegaEndOfSpeechMs = (typeof VEGA_END_OF_SPEECH_MS)[number];

export const VEGA_DEFAULTS = {
  hostId: 'local',
  voice: 'Sulafat',
  model: 'gemini-3.8-live',
  geminiEndpoint: 'vertex',
  vertexProject: '',
  vertexRegion: 'us-central1',
  endOfSpeechMs: '500',
  silenceTimeoutSec: 60,
  voiceEngine: 'auto',
  brainModel: 'opus',
  sttPrimary: 'gemini-3.5-flash',
  sttFallback: 'whisper-base',
  elevenVoice: 'EXAVITQu4vr4xnSDxMaL',
  fallbackVoice: 'Yelda',
} as const;

const distinctUpTo = (entries: readonly string[], maxLength: number, maxCount: number): string[] => {
  const kept = entries.map((entry) => entry.trim()).filter((entry) => entry.length > 0 && entry.length <= maxLength);
  return [...new Set(kept)].slice(0, maxCount);
};

/** Trimmed, distinct, non-empty patterns within the length cap, at most `VEGA_PATTERNS_MAX`. */
export const sanitizeVegaPatterns = (entries: readonly string[]): string[] =>
  distinctUpTo(entries, VEGA_PATTERN_MAX_LENGTH, VEGA_PATTERNS_MAX);

export const sanitizeVegaKnownNames = (entries: readonly string[]): string[] =>
  distinctUpTo(entries, VEGA_KNOWN_NAME_MAX_LENGTH, VEGA_KNOWN_NAMES_MAX);

/** Gemini Live prebuilt voices offered as cards; any other Live voice name can still be typed under Advanced. */
export const VEGA_LIVE_VOICES = [
  { id: 'Sulafat', gender: 'female' },
  { id: 'Aoede', gender: 'female' },
  { id: 'Kore', gender: 'female' },
  { id: 'Leda', gender: 'female' },
  { id: 'Puck', gender: 'male' },
  { id: 'Charon', gender: 'male' },
  { id: 'Orus', gender: 'male' },
  { id: 'Fenrir', gender: 'male' },
] as const;

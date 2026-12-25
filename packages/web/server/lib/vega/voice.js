import { batchEar, createStagedHearing } from './hearing.js';
import { createElevenLabsVoice } from './elevenlabs-voice.js';
import { createHearingTicket, elevenLabsMissing } from './elevenlabs.js';
import { createFallbackVoiceSession } from './fallback-voice.js';
import { createGeminiTtsStream } from './gemini-tts.js';
import { openGoogleSentence, openScribeSentence } from './live-hearing.js';
import { createSpeechOut } from './speech-out.js';
import { LOCAL_STT_MODELS, createGeminiStt, createLocalStt, openVegaTranscriber, spokenWords } from './stt.js';
import { VoiceServiceError } from './voice-service.js';
import { createVoiceStages } from './voice-stages.js';

const ELEVENLABS = 'elevenlabs';
const GOOGLE = 'google';
const LOCAL = 'local';
// Google's first sound takes about 0.6 s (measured 2026-12-22).
const GOOGLE_FIRST_SOUND_MS = 2000;

/** Google's text-to-speech and batch recognition report plain errors; the stages need to know what kind they are. */
const asGoogleError = (error) => new VoiceServiceError('Google', error.message);

/**
 * Vega's hearing and speech, each with its own order of services: ElevenLabs, then Google, then this machine.
 *
 * @param {{ settings: () => ReturnType<typeof import('./settings.js').readVegaSettings>, elevenLabsKey: () => string | undefined,
 *   googleKey: () => string | undefined, names: () => string[], dictationService?: object, speakLocally: (text: string) => Promise<Buffer>,
 *   elevenLabsUrl?: string, googleUrl?: string, onChange: () => void, fetchImpl?: typeof fetch, logger?: Pick<Console, 'warn' | 'info'> }} options
 */
export function createVegaVoice({ settings, elevenLabsKey, googleKey, names, dictationService, speakLocally, elevenLabsUrl, googleUrl, onChange, fetchImpl, logger = console }) {
  const elevenLabs = { id: ELEVENLABS, label: 'ElevenLabs', missing: () => elevenLabsMissing(elevenLabsKey()) };
  const google = { id: GOOGLE, label: 'Google', missing: () => (googleKey() ? null : 'Google anahtarı yok'), setup: googleKey };
  // The fallback engine is the choice for private topics: neither the sound nor the answer leaves this machine.
  const isPrivate = () => settings().voiceEngine === 'fallback';
  const localPrimary = () => {
    const { sttPrimary } = settings();
    if (LOCAL_STT_MODELS[sttPrimary]) return sttPrimary;
    return isPrivate() ? 'whisper-base' : null;
  };
  const refuseWhenLocal = () => {
    if (localPrimary()) throw Object.assign(new Error('hearing stays on this machine'), { account: true, reason: 'Duyma yerelde kalıyor' });
  };
  const localHearing = () => {
    const engine = settings().sttFallback;
    return dictationService && LOCAL_STT_MODELS[engine] ? { id: LOCAL, label: 'yerel tanıma' } : { id: LOCAL, label: 'yalnız yazı', missing: () => 'yerel tanıma yok' };
  };
  const hearingStages = createVoiceStages({
    title: 'Duyma',
    stages: () => [{ ...elevenLabs, setup: elevenLabsKey }, google, localHearing()],
    onChange,
  });
  const localSpeech = { id: LOCAL, label: 'yerel ses' };
  const speechStages = createVoiceStages({
    title: 'Konuşma',
    stages: () => isPrivate() ? [localSpeech] : [
      // A paid voice fails like a bad account; another voice or key is worth asking again at once.
      { ...elevenLabs, setup: () => `${elevenLabsKey()} ${settings().elevenVoice}` },
      google,
      localSpeech,
    ],
    onChange,
  });

  const openGoogle = (handlers) => {
    const { geminiEndpoint: endpoint, vertexProject: project, sttPrimary } = settings();
    const apiKey = googleKey();
    if (!apiKey) throw Object.assign(new Error('no Google key'), { account: true, reason: google.missing() });
    // On Vertex the live model runs inside a project; without one Google hears the finished sentence instead.
    if (endpoint === 'vertex' && !project) return batchEar(googleStt(apiKey, endpoint, sttPrimary));
    return openGoogleSentence({ apiKey, names: names(), endpoint, project, url: googleUrl, ...handlers });
  };
  const googleStt = (apiKey, endpoint, model) => {
    const stt = createGeminiStt({ apiKey, model, endpoint, hints: names(), fetchImpl });
    return {
      partialsAtOnce: stt.partialsAtOnce,
      transcribe: (pcm, timeoutMs) => stt.transcribe(pcm, timeoutMs).catch((error) => Promise.reject(asGoogleError(error))),
    };
  };

  const openHearing = () => {
    const current = settings();
    const primary = localPrimary();
    if (primary) return openVegaTranscriber({ settings: { ...current, sttPrimary: primary }, dictationService, logger });
    const { geminiEndpoint, sttPrimary, sttFallback } = current;
    const localStt = dictationService && LOCAL_STT_MODELS[sttFallback] ? createLocalStt(dictationService, sttFallback) : null;
    return createStagedHearing({
      voiceStages: hearingStages,
      localStage: LOCAL,
      ears: {
        [ELEVENLABS]: { open: (handlers) => openScribeSentence({ apiKey: elevenLabsKey(), names: names(), apiUrl: elevenLabsUrl, ...handlers }) },
        [GOOGLE]: { open: openGoogle, stt: googleKey() ? googleStt(googleKey(), geminiEndpoint, sttPrimary) : undefined },
        [LOCAL]: { open: () => batchEar(localStt), stt: localStt },
      },
      close: () => localStt?.close(),
      logger,
    });
  };

  const elevenLabsVoice = createElevenLabsVoice({ apiKey: elevenLabsKey, voiceId: () => settings().elevenVoice, apiUrl: elevenLabsUrl });
  const speechOut = createSpeechOut({
    voiceStages: speechStages,
    voices: {
      [ELEVENLABS]: { speak: elevenLabsVoice.speak, warms: true },
      [GOOGLE]: {
        warms: true,
        firstSoundMs: GOOGLE_FIRST_SOUND_MS,
        async *speak(text, signal) {
          try {
            yield* createGeminiTtsStream({ apiKey: googleKey(), voiceName: settings().voice, endpoint: settings().geminiEndpoint, fetchImpl })(text, signal);
          } catch (error) {
            throw asGoogleError(error);
          }
        },
      },
      [LOCAL]: {
        warms: true,
        async *speak(text) {
          yield await speakLocally(text);
        },
      },
    },
    logger,
  });

  return {
    speechOut,
    /** The line between the microphone and the brain: every heard sentence goes to the brain session as it is. */
    createSession() {
      if (speechStages.pick()?.id === ELEVENLABS) elevenLabsVoice.open();
      return createFallbackVoiceSession({ openTranscriber: async () => openHearing(), synthesize: speechOut.speak, logger });
    },
    /** For a phone that hears by itself: see `createPhoneHearing`. */
    phone: {
      async ticket() {
        refuseWhenLocal();
        const apiKey = elevenLabsKey();
        if (!apiKey) throw Object.assign(new Error('no ElevenLabs key'), { account: true, reason: elevenLabsMissing(apiKey) });
        return createHearingTicket({ apiKey, names: names(), apiUrl: elevenLabsUrl, fetchImpl });
      },
      openGoogle(handlers) {
        refuseWhenLocal();
        const ear = openGoogle(handlers);
        return { ...ear, finish: async () => spokenWords(await ear.finish()) };
      },
    },
    status: () => ({ hearing: localPrimary() ? null : hearingStages.status(), speech: speechStages.status() }),
    close: elevenLabsVoice.close,
  };
}

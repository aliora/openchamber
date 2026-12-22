import { EventEmitter } from 'node:events';

import { pcm16ToWav } from '../dictation/audio.js';
import { spokenDecision } from './yes-or-no.js';

export const STT_PRIMARY_ENGINES = ['gemini-3.5-flash', 'gemini-3.8-flash', 'whisper-base', 'whisper-turbo'];
export const STT_FALLBACK_ENGINES = ['whisper-base', 'text'];
export const DEFAULT_STT_HINTS = ['Vega', 'Gate', 'Zone', 'Lens', 'OpenChamber', 'Opus', 'Sonnet', 'Haiku', 'Gemini', 'Pi5', 'MSI', 'Visiosoft'];
export const LOCAL_STT_MODELS = { 'whisper-base': 'whisper-base-int8', 'whisper-turbo': 'whisper-turbo-int8' };

// Measured median 1.1 s on Mac, MSI and Pi5 (G23a); past this the local model answers sooner than waiting on.
const GOOGLE_TIMEOUT_MS = 1500;
// A 13.5 s sentence took 1.4-2.7 s (G26); a long one cut at 1.5 s fell to Whisper and lost words like "Vega".
const SHORT_UTTERANCE_SEC = 4;
const TIMEOUT_PER_LONGER_SEC_MS = 150;
const GOOGLE_PARTIAL_TIMEOUT_MS = 4000;
// An answer takes about 1.3 s; three overlapping requests bring new words every half second (measured 2026-12-22).
const GOOGLE_PARTIALS_AT_ONCE = 3;
const SAMPLE_RATE = 16000;
const PCM16_BYTES_PER_SEC = SAMPLE_RATE * 2;
const PROMPT = 'Bu ses kaydını Türkçe olarak kelimesi kelimesine yazıya dök. Yalnız konuşulan metni yaz, başka hiçbir şey ekleme.';
// Not in PROMPT: asked on every sentence, it lost a clearly spoken "tamam" and "başla" (measured 2026-12-22).
const SPEECH_CHECK_PROMPT = `${PROMPT} Tek bir kısa kelime de konuşmadır, onu yaz. Kayıtta hiç insan sesi yoksa yalnız [KONUŞMA YOK] yaz.`;
export const TEXT_MODE_LINE = 'Sesini şu an yazıya çeviremiyorum. Yazarak devam edebilirsin.';

// Whisper and Gemini describe a noise instead of staying silent: "[Müzik çalıyor]", "(Gerilim)", at times cut before the bracket closes.
const SOUND_LABEL = /\[[^\]]*(?:\]|$)|\([^)]*(?:\)|$)|\*[^*]+\*/g;
// What they write for a noise without a label: the start of a subtitle file, or a line video subtitles end with.
const SUBTITLE_START = /^(?:00:)?00:\d\d$/;
const SUBTITLE_LINES = new Set([
  'izlediğiniz için teşekkürler',
  'izlediğiniz için teşekkür ederim',
  'izlediğiniz için teşekkür ederiz',
  'beni izlediğiniz için teşekkür ederim',
  'altyazı mk',
  'abone olmayı unutmayın',
  'bu videonun',
]);

const bareWords = (text) => text.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}\s]/gu, '').trim();

/** The words a person said in a transcript; '' when the engine only described or made up a sound. */
export function spokenWords(transcript) {
  const words = transcript.replace(SOUND_LABEL, ' ').replace(/\s+/g, ' ').trim();
  const bare = bareWords(words);
  return !bare || SUBTITLE_START.test(words) || SUBTITLE_LINES.has(bare) ? '' : words;
}

export const generateContentUrl = (endpoint, model) =>
  endpoint === 'aistudio'
    ? `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`
    : `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent`;

export function sttPrompt(hints) {
  const names = [...new Set(hints.map((hint) => hint.trim()).filter(Boolean))];
  return names.length ? `${PROMPT} Geçebilecek özel isimler (duyduğun buysa bu yazımı kullan): ${names.join(', ')}.` : PROMPT;
}

/** One generateContent call per utterance; the key goes in the URL and never into an error message. */
/** How long Google may take on an utterance before the local model answers instead; longer speech gets longer. */
export const googleTimeoutFor = (pcmBytes) =>
  Math.round(GOOGLE_TIMEOUT_MS + Math.max(0, pcmBytes / PCM16_BYTES_PER_SEC - SHORT_UTTERANCE_SEC) * TIMEOUT_PER_LONGER_SEC_MS);

export function createGeminiStt({ apiKey, model, endpoint = 'vertex', hints = DEFAULT_STT_HINTS, fetchImpl = fetch }) {
  const url = `${generateContentUrl(endpoint, model)}?key=${encodeURIComponent(apiKey)}`;
  const prompt = sttPrompt(hints);
  const names = new Set(hints.map(bareWords));
  const ask = async (pcm, text, timeout) => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: pcm16ToWav(pcm, SAMPLE_RATE).toString('base64') } }, { text }] }],
        generationConfig: { temperature: 0, thinkingConfig: { thinkingBudget: 0 } },
      }),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error(`Gemini STT HTTP ${response.status}`);
    const json = await response.json();
    return (json.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join('').trim();
  };
  return {
    partialsAtOnce: GOOGLE_PARTIALS_AT_ONCE,
    async transcribe(pcm, timeout = googleTimeoutFor(pcm.length)) {
      const text = await ask(pcm, prompt, timeout);
      // For a keyboard or a beep Gemini writes a lone name from the hints, or "Evet", which would approve a permission.
      const doubtful = names.has(bareWords(text)) || spokenDecision(text);
      return doubtful && !spokenWords(await ask(pcm, SPEECH_CHECK_PROMPT, timeout)) ? '' : text;
    },
  };
}

/** Local Whisper through the dictation service. A missing model is an error: it is installed from Settings, not on first use. */
export function createLocalStt(dictationService, engine) {
  const modelId = LOCAL_STT_MODELS[engine];
  let opening = null;
  const open = async () => {
    const status = await dictationService.getStatus({ provider: 'local', localModel: modelId, language: 'tr' });
    if (!status.models?.find((model) => model.id === modelId)?.installed) throw new Error(`${engine} is not installed on this machine`);
    const result = await dictationService.createSttSession({ provider: 'local', language: 'tr', localModel: modelId });
    if (result.error) throw new Error(result.error);
    return result.session;
  };
  const session = () => {
    opening ??= open().catch((error) => {
      opening = null;
      throw error;
    });
    return opening;
  };
  const hear = async (pcm) => {
    const transcriber = await session();
    return new Promise((resolve, reject) => {
      const onTranscript = ({ transcript }) => done(() => resolve(String(transcript ?? '').trim()));
      const onError = (error) => done(() => reject(error));
      const done = (settle) => {
        transcriber.off('transcript', onTranscript);
        transcriber.off('error', onError);
        settle();
      };
      transcriber.on('transcript', onTranscript);
      transcriber.on('error', onError);
      transcriber.appendPcm16(pcm);
      transcriber.commit();
    });
  };
  // The session answers without saying which audio it heard, so an interim and a final request must not overlap.
  let last = Promise.resolve();
  return {
    transcribe(pcm) {
      const result = last.then(() => hear(pcm));
      last = result.catch(() => undefined);
      return result;
    },
    close() {
      void opening?.then((transcriber) => transcriber.close()).catch(() => undefined);
      opening = null;
    },
  };
}

/**
 * The transcriber the local voice line talks to: the chosen engine first, the backup when it fails or is slow.
 * When neither hears, it says once that typing still works (`unavailable`) and drops the utterance.
 */
export function createVegaTranscriber({ primary, fallback, logger = console }) {
  const emitter = new EventEmitter();
  let pcm = Buffer.alloc(0);
  let warned = false;
  let working = primary;
  let answered = Promise.resolve();

  const hear = async (audio) => {
    try {
      const text = await primary.transcribe(audio);
      working = primary;
      return spokenWords(text);
    } catch (error) {
      logger.warn('[vega] speech recognition failed:', error.message);
      if (!fallback) throw error;
      working = fallback;
    }
    return spokenWords(await fallback.transcribe(audio));
  };

  return Object.assign(emitter, {
    appendPcm16(chunk) {
      pcm = Buffer.concat([pcm, chunk]);
    },
    get partialsAtOnce() {
      return working.partialsAtOnce ?? 1;
    },
    /** The words of an unfinished sentence, from the engine that heard the last one; '' when it fails, as the final request reports it. */
    partial(audio) {
      return working.transcribe(audio, GOOGLE_PARTIAL_TIMEOUT_MS).then(spokenWords).catch((error) => {
        logger.warn('[vega] interim speech recognition failed:', error.message);
        return '';
      });
    },
    commit() {
      const audio = pcm;
      pcm = Buffer.alloc(0);
      const answer = hear(audio).then(
        (transcript) => () => emitter.emit('transcript', { transcript }),
        (error) => () => {
          logger.warn('[vega] no speech recognition left:', error.message);
          emitter.emit('transcript', { transcript: '' });
          if (warned) return;
          warned = true;
          emitter.emit('unavailable', { line: TEXT_MODE_LINE });
        },
      );
      // An answer does not say which sentence it belongs to, so a slow backup must not let the next sentence pass it.
      answered = Promise.all([answered, answer]).then(([, tell]) => tell());
    },
    close() {
      primary.close?.();
      fallback?.close?.();
    },
  });
}

/** Builds the transcriber from Vega's settings; a Google engine without a key falls straight to the backup. */
export function openVegaTranscriber({ settings, apiKey, endpoint, dictationService, fetchImpl, logger }) {
  const build = (engine) => {
    if (engine === 'text') return null;
    if (LOCAL_STT_MODELS[engine]) return dictationService ? createLocalStt(dictationService, engine) : null;
    if (!apiKey) return null;
    return createGeminiStt({ apiKey, model: engine, endpoint, hints: settings.sttHints, fetchImpl });
  };
  const primary = build(settings.sttPrimary);
  const fallback = settings.sttFallback === settings.sttPrimary ? null : build(settings.sttFallback);
  const unavailable = { transcribe: () => Promise.reject(new Error(`${settings.sttPrimary} has no key or local service`)) };
  return createVegaTranscriber({ primary: primary ?? fallback ?? unavailable, fallback: primary ? fallback : null, logger });
}

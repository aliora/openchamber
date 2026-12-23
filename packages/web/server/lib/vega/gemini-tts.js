import { Pcm16MonoResampler } from '../dictation/audio.js';
import { generateContentUrl } from './stt.js';

export const DEFAULT_TTS_MODEL = 'gemini-3.8-flash-tts';
export const DEFAULT_TTS_VOICE = 'Sulafat';
const OUTPUT_RATE = 24000;
const TIMEOUT_MS = 15000;

const sampleRateOf = (mimeType) => Number(/rate=(\d+)/i.exec(mimeType ?? '')?.[1]) || OUTPUT_RATE;
const RIFF_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const FMT_SAMPLE_RATE_OFFSET = 4;

/** Raw PCM as is; a WAV gives only its data chunk, since the chunks after it (C2PA provenance) would play as noise. */
const pcmOf = (bytes, mimeType) => {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') return { pcm: bytes, rate: sampleRateOf(mimeType) };
  let rate = OUTPUT_RATE;
  for (let offset = RIFF_HEADER_BYTES; offset + CHUNK_HEADER_BYTES <= bytes.length; ) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const body = offset + CHUNK_HEADER_BYTES;
    if (id === 'fmt ') rate = bytes.readUInt32LE(body + FMT_SAMPLE_RATE_OFFSET);
    if (id === 'data') return { pcm: bytes.subarray(body, Math.min(body + size, bytes.length)), rate };
    offset = body + size + (size % 2);
  }
  throw new Error('Gemini TTS returned a WAV without audio');
};

const speechRequest = (text, voiceName) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
    },
  }),
});

/** The same voice as it is made: 24 kHz PCM16 pieces, the first after about 0.6 s where the whole line takes 1.8 s (measured 2026-12-22). */
export function createGeminiTtsStream({ apiKey, model = DEFAULT_TTS_MODEL, voiceName = DEFAULT_TTS_VOICE, endpoint = 'vertex', fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  const url = `${generateContentUrl(endpoint, model).replace(/:generateContent$/, ':streamGenerateContent')}?alt=sse&key=${encodeURIComponent(apiKey)}`;
  return async function* speak(text, signal) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(url, { ...speechRequest(text, voiceName), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok || !response.body) throw new Error(`Gemini TTS HTTP ${response.status}`);
    const decoder = new TextDecoder();
    let buffer = '';
    let heard = false;
    for await (const bytes of response.body) {
      buffer += decoder.decode(bytes, { stream: true }).replaceAll('\r\n', '\n');
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const event = JSON.parse(buffer.slice(0, end).replace(/^data: ?/, ''));
        buffer = buffer.slice(end + 2);
        for (const { inlineData } of event.candidates?.[0]?.content?.parts ?? []) {
          if (!inlineData?.data) continue;
          if (sampleRateOf(inlineData.mimeType) !== OUTPUT_RATE) throw new Error(`Gemini TTS streamed ${inlineData.mimeType}`);
          heard = true;
          yield Buffer.from(inlineData.data, 'base64');
        }
      }
    }
    if (!heard) throw new Error('Gemini TTS returned no audio');
  };
}

/** Gemini text-to-speech as 24 kHz PCM16; the key goes in the URL and never into an error message. */
export function createGeminiTts({ apiKey, model = DEFAULT_TTS_MODEL, voiceName = DEFAULT_TTS_VOICE, endpoint = 'vertex', fetchImpl = fetch, timeoutMs = TIMEOUT_MS }) {
  const url = `${generateContentUrl(endpoint, model)}?key=${encodeURIComponent(apiKey)}`;
  return async (text) => {
    const response = await fetchImpl(url, { ...speechRequest(text, voiceName), signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`Gemini TTS HTTP ${response.status}`);
    const json = await response.json();
    const audio = (json.candidates?.[0]?.content?.parts ?? []).find((part) => part.inlineData?.data)?.inlineData;
    if (!audio) throw new Error('Gemini TTS returned no audio');
    const { pcm, rate } = pcmOf(Buffer.from(audio.data, 'base64'), audio.mimeType);
    return rate === OUTPUT_RATE ? pcm : new Pcm16MonoResampler({ inputRate: rate, outputRate: OUTPUT_RATE }).processChunk(pcm);
  };
}

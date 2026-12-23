import { toElevenLabsKeyterms } from '../dictation/elevenlabs-session.js';
import { VoiceServiceError, withoutKey } from './voice-service.js';

const API_URL = 'https://api.elevenlabs.io';
const HEARING_MODEL = 'scribe_v3_live';
const TOKEN_TIMEOUT_MS = 3000;
const NO_KEY = 'ElevenLabs anahtarı yok';

export const elevenLabsMissing = (key) => (key ? null : NO_KEY);

export const elevenLabsSocketUrl = (path, query, apiUrl = API_URL) => `${apiUrl.replace(/^http/, 'ws')}${path}?${query}`;

/** Turkish with English words in it, the names as key terms, and no "ııı". The client marks the end of a sentence itself. */
export function hearingUrl({ names, token, apiUrl }) {
  const query = new URLSearchParams({
    model_id: HEARING_MODEL,
    audio_format: 'pcm_16000',
    language_code: 'tr',
    multilang_mode: 'true',
    secondary_languages: 'en',
    no_verbatim: 'true',
  });
  for (const name of toElevenLabsKeyterms(names)) query.append('keyterms', name);
  if (token) query.set('token', token);
  return elevenLabsSocketUrl('/v1/speech-to-text/realtime', query, apiUrl);
}

/** The address of one hearing connection that carries a single-use token, for a phone that must not have the key. */
export async function createHearingTicket({ apiKey, names, apiUrl = API_URL, fetchImpl = fetch }) {
  let response;
  try {
    response = await fetchImpl(`${apiUrl}/v1/single-use-token/realtime_scribe`, {
      method: 'POST',
      headers: { 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch (error) {
    throw new VoiceServiceError('ElevenLabs', withoutKey(error.message, apiKey));
  }
  if (!response.ok) throw new VoiceServiceError('ElevenLabs', `HTTP ${response.status} ${withoutKey(await response.text(), apiKey).slice(0, 200)}`);
  const { token } = await response.json();
  if (!token) throw new VoiceServiceError('ElevenLabs', 'no token in the answer');
  return hearingUrl({ names, token, apiUrl });
}

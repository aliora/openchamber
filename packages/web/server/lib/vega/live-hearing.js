import WebSocket from 'ws';

import { hearingUrl } from './elevenlabs.js';
import { VoiceServiceError, withoutKey } from './voice-service.js';

const PCM16_BYTES_PER_MS = 32;
const CONNECT_TIMEOUT_MS = 1500;
// The words come about 0.2 s after the last sound from ElevenLabs and 0.3 s from Google (measured 2026-12-23).
const ANSWER_TIMEOUT_MS = 1000;
const GOOGLE_ANSWER_TIMEOUT_MS = 1200;
// Google drops the final words of audio that is ended before it was worked through, at about three times its length.
const GOOGLE_CATCH_UP = 3;
// Google closes a sentence by itself after a pause, and then says nothing more when the audio ends.
const SETTLED_WAIT_MS = 500;
const GOOGLE_MODEL = 'gemini-3.5-transcribe-live';

/**
 * One sentence over one socket of its own: what is said before the socket is ready waits for it, so no beginning is
 * cut, and nothing is sent, or billed, between sentences.
 *
 * @param {{ service: 'ElevenLabs' | 'Google', url: string, key: string, headers?: Record<string, string>, onPartial: (text: string) => void,
 *   onFail: (error: VoiceServiceError) => void, protocol: (line: object) => { audio: (pcm: Buffer) => object, end: () => object,
 *   setup?: object, heard?: () => string, read: (message: object) => void }, endDelayMs?: (audioMs: number, readyMs: number) => number, answerTimeoutMs: number }} options
 */
function openSentence({ service, url, key, headers, onPartial, onFail, protocol, endDelayMs = () => 0, answerTimeoutMs }) {
  const socket = new WebSocket(url, { headers, handshakeTimeout: CONNECT_TIMEOUT_MS });
  const waiting = [];
  let readyAt = 0;
  let audioMs = 0;
  let over = false;
  let timer = setTimeout(() => fail('no connection in time'), CONNECT_TIMEOUT_MS);
  let answer = null;

  const close = () => {
    over = true;
    clearTimeout(timer);
    socket.close();
  };
  const fail = (detail) => {
    if (over) return;
    close();
    const error = new VoiceServiceError(service, withoutKey(detail, key));
    if (answer) answer.reject(error);
    else onFail(error);
  };
  const send = (message) => {
    if (readyAt) socket.send(JSON.stringify(message));
    else waiting.push(message);
  };
  const requestEnd = () => {
    const delay = endDelayMs(audioMs, Date.now() - readyAt);
    timer = setTimeout(() => {
      send(lines.end());
      const early = lines.heard?.();
      timer = setTimeout(() => (early ? line.final(early) : fail('no final words in time')), early ? SETTLED_WAIT_MS : answerTimeoutMs);
    }, delay);
  };
  const line = {
    ready() {
      clearTimeout(timer);
      readyAt = Date.now();
      for (const message of waiting.splice(0)) send(message);
      if (answer) requestEnd();
    },
    partial(text) {
      if (!over && !answer) onPartial(text);
    },
    final(text) {
      if (over || !answer) return;
      close();
      answer.resolve(text.trim());
    },
    fail,
  };
  const lines = protocol(line);

  socket.on('open', () => {
    if (lines.setup) socket.send(JSON.stringify(lines.setup));
  });
  socket.on('message', (data) => {
    if (over) return;
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      fail('unreadable answer');
      return;
    }
    lines.read(message);
  });
  socket.on('unexpected-response', (_request, response) => {
    let body = '';
    response.on('data', (piece) => {
      body += piece;
    });
    response.on('end', () => fail(`HTTP ${response.statusCode} ${body.slice(0, 200)}`));
  });
  socket.on('error', (error) => fail(error.message));
  socket.on('close', (code, reason) => fail(`closed ${code} ${reason}`));

  return {
    live: true,
    push(pcm) {
      if (over) return;
      audioMs += pcm.length / PCM16_BYTES_PER_MS;
      send(lines.audio(pcm));
    },
    /** The sentence is over: its final words, or the error that kept them away. */
    finish() {
      return new Promise((resolve, reject) => {
        answer = { resolve, reject };
        if (over) reject(new VoiceServiceError(service, 'closed'));
        else if (readyAt) requestEnd();
      });
    },
    cancel: close,
  };
}

/** ElevenLabs Scribe. */
export function openScribeSentence({ apiKey, names, apiUrl, onPartial, onFail }) {
  const chunk = (pcm, commit) => ({ message_type: 'input_audio_chunk', audio_base_64: pcm.toString('base64'), commit, sample_rate: 16000 });
  return openSentence({
    service: 'ElevenLabs',
    url: hearingUrl({ names, apiUrl }),
    key: apiKey,
    headers: { 'xi-api-key': apiKey },
    onPartial,
    onFail,
    answerTimeoutMs: ANSWER_TIMEOUT_MS,
    protocol: (line) => ({
      audio: (pcm) => chunk(pcm, false),
      end: () => chunk(Buffer.alloc(0), true),
      read({ message_type: type, text = '', error = '' }) {
        if (type === 'session_started') line.ready();
        else if (type === 'partial_transcript') line.partial(text);
        else if (type === 'committed_transcript' || type === 'insufficient_audio_activity') line.final(text);
        else if (error) line.fail(`${type} ${error}`);
      },
    }),
  });
}

/** Google's live transcription; on Vertex the model belongs to a project. */
export function openGoogleSentence({ apiKey, names, endpoint, project, url, onPartial, onFail }) {
  const vertex = endpoint === 'vertex';
  const base =
    url ??
    (vertex
      ? 'wss://aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1beta1.LlmBidiService/BidiGenerateContent'
      : 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent');
  let heard = '';
  let settled = false;
  return openSentence({
    service: 'Google',
    url: `${base}?key=${encodeURIComponent(apiKey)}`,
    key: apiKey,
    onPartial,
    onFail,
    answerTimeoutMs: GOOGLE_ANSWER_TIMEOUT_MS,
    endDelayMs: (audioMs, readyMs) => Math.max(0, audioMs / GOOGLE_CATCH_UP - readyMs),
    protocol: (line) => ({
      setup: {
        setup: {
          model: vertex ? `projects/${project}/locations/global/publishers/google/models/${GOOGLE_MODEL}` : `models/${GOOGLE_MODEL}`,
          generationConfig: { responseModalities: ['TEXT'] },
          inputAudioTranscription: { languageCodes: ['tr-TR', 'en-US'], customVocabulary: names },
        },
      },
      audio: (pcm) => ({ realtimeInput: { audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }),
      end: () => ({ realtimeInput: { audioStreamEnd: true } }),
      heard: () => (settled ? heard : ''),
      read({ setupComplete, serverContent }) {
        if (setupComplete) line.ready();
        if (serverContent?.interimInputTranscription?.text) {
          settled = false;
          line.partial(`${heard} ${serverContent.interimInputTranscription.text}`.trim());
        }
        if (serverContent?.inputTranscription?.text) heard += serverContent.inputTranscription.text;
        if (serverContent?.generationComplete) {
          settled = true;
          line.final(heard);
        }
      },
    }),
  });
}

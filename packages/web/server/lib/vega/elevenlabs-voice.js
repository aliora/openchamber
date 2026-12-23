import WebSocket from 'ws';

import { elevenLabsSocketUrl } from './elevenlabs.js';
import { VoiceServiceError, withoutKey } from './voice-service.js';

const MODEL = 'eleven_v4_turbo';
// Opening takes about 0.27 s and the first sound 0.18-0.36 s more (measured 2026-12-23); past this the next voice is sooner.
const FIRST_SOUND_TIMEOUT_MS = 1000;
const NEXT_SOUND_TIMEOUT_MS = 3000;
// The server closes a socket that is silent for 20 s.
const KEEP_ALIVE_MS = 15 * 1000;
const IDLE_CLOSE_MS = 5 * 60 * 1000;

/**
 * ElevenLabs speech as 24 kHz PCM16 over one socket kept open for the call, so a line does not wait for a connection.
 * Lines are made one after another: the answer does not say which line a sound belongs to.
 *
 * @param {{ apiKey: () => string | undefined, voiceId: () => string, apiUrl?: string }} options Both are read for every line.
 */
export function createElevenLabsVoice({ apiKey, voiceId, apiUrl }) {
  let line = null;
  let turn = Promise.resolve();
  // Counts failures: the lines that were waiting behind the failed one go to the next voice with it.
  let failures = 0;
  let lastFailure = null;

  const connect = () => {
    const key = apiKey();
    const voice = voiceId();
    const query = new URLSearchParams({ model_id: MODEL, output_format: 'pcm_24000', language_code: 'tr' });
    const socket = new WebSocket(elevenLabsSocketUrl('/v1/text-to-dialogue/stream-input', query, apiUrl), { headers: { 'xi-api-key': key } });
    const events = [];
    let wake = () => {};
    const tell = (event) => {
      events.push(event);
      wake();
    };
    const send = (message) => socket.send(JSON.stringify(message));
    const connection = {
      key,
      voice,
      over: false,
      usedAt: Date.now(),
      say(text) {
        connection.usedAt = Date.now();
        const inputs = () => {
          send({ inputs: [{ text, voice_id: voice, new_turn: true }] });
          send({ flush: true });
        };
        if (socket.readyState === WebSocket.OPEN) inputs();
        else socket.once('open', inputs);
      },
      /** The next piece of sound, `end`, or a failure; `timeout` after waiting too long. */
      async next(timeoutMs, signal) {
        signal.throwIfAborted();
        if (events.length === 0) {
          await new Promise((resolve) => {
            const timer = setTimeout(resolve, timeoutMs);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
            signal.addEventListener('abort', wake, { once: true });
          });
          signal.removeEventListener('abort', wake);
        }
        signal.throwIfAborted();
        return events.shift() ?? { failure: 'no sound in time' };
      },
      close() {
        connection.over = true;
        clearInterval(keepAlive);
        socket.close();
        if (line === connection) line = null;
      },
    };
    const keepAlive = setInterval(() => {
      if (Date.now() - connection.usedAt > IDLE_CLOSE_MS) connection.close();
      else if (socket.readyState === WebSocket.OPEN) send({ keep_alive: true });
    }, KEEP_ALIVE_MS);
    keepAlive.unref();
    const fail = (detail) => {
      if (connection.over) return;
      connection.close();
      tell({ failure: withoutKey(detail, key) });
    };
    socket.on('open', () => send({ voices: [voice] }));
    socket.on('message', (data) => {
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        fail('unreadable answer');
        return;
      }
      if (message.error) {
        fail(`${message.error} ${message.message ?? ''}`);
        return;
      }
      if (message.audio) tell({ sound: Buffer.from(message.audio, 'base64') });
      if ('is_final_audio_for_turn' in message) tell({ end: true });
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
    return connection;
  };

  const open = () => {
    if (line && (line.key !== apiKey() || line.voice !== voiceId())) line.close();
    line ??= connect();
    return line;
  };

  const makeSound = async function* (text, signal) {
    const connection = open();
    let finished = false;
    let started = false;
    try {
      connection.say(text);
      for (;;) {
        const { sound, end, failure } = await connection.next(started ? NEXT_SOUND_TIMEOUT_MS : FIRST_SOUND_TIMEOUT_MS, signal);
        if (failure || (end && !started)) {
          failures += 1;
          lastFailure = new VoiceServiceError('ElevenLabs', failure ?? 'no sound');
          throw lastFailure;
        }
        if (end) {
          finished = true;
          return;
        }
        started = true;
        yield sound;
      }
    } finally {
      // There is no way to take a line back; the rest of it ends with the socket, and the next line finds a new one.
      if (!finished) {
        connection.close();
        if (signal.aborted) open();
      }
    }
  };

  return {
    /** Connects ahead of the first line. */
    open() {
      if (apiKey()) open();
    },
    async *speak(text, signal) {
      const before = turn;
      const failuresBefore = failures;
      let done;
      turn = new Promise((resolve) => {
        done = resolve;
      });
      try {
        await before;
        signal.throwIfAborted();
        if (failures !== failuresBefore) throw lastFailure;
        yield* makeSound(text, signal);
      } finally {
        done();
      }
    },
    close() {
      line?.close();
    },
  };
}

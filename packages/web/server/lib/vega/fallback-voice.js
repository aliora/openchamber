import { EventEmitter } from 'node:events';
import { z } from 'zod';

import { pcm16lePeakAbs } from '../dictation/audio.js';
import { describeFailure } from './errors.js';
import { splitForSpeech } from './spoken-reply.js';
import { VEGA_TOOLS } from './tools.js';

const INPUT_BYTES_PER_MS = 32;
const OUTPUT_BYTES_PER_MS = 48;
const OUTPUT_CHUNK_MS = 100;
// Audio sent ahead of real time, so a late timer does not leave a gap in the client's playback.
const PLAYBACK_LEAD_MS = 300;
const SPEECH_PEAK = 1500;
const BARGE_IN_PEAK = 3000;
const BARGE_IN_MS = 300;
const END_OF_SPEECH_SILENCE_MS = 600;
const MIN_SPEECH_MS = 200;
// New speech between two interim transcripts of the sentence being said.
const PARTIAL_SPEECH_MS = 400;
const MAX_UTTERANCE_MS = 20000;
const PRE_ROLL_MS = 300;
// Pauses between words reset the barge-in count, so the first words of a sentence said over Vega come before it fires.
const BARGE_IN_PRE_ROLL_MS = 2000;
const HISTORY_TURNS = 10;
const decisionSchema = z.object({
  say: z.string().trim().catch(''),
  tool: z
    .object({
      name: z.enum(VEGA_TOOLS.map((tool) => tool.name)),
      args: z.record(z.string(), z.unknown()).catch({}),
    })
    .nullable()
    .catch(null),
});
export const NOT_UNDERSTOOD = 'Bunu anlayamadım, bir daha söyler misin?';

const toolList = VEGA_TOOLS.map((tool) => `- ${tool.name}(${Object.keys(tool.parameters.properties).join(', ')}): ${tool.description}`).join('\n');

export function buildFallbackSystemText({ hostLabels }) {
  return `Sen Vega'sın: kullanıcının sesli asistanı. Bağlı makineler: ${hostLabels.join(', ') || 'yalnız bu makine'}.
Kullanıcının dilinde cevap ver; emin değilsen Türkçe konuş.
Her kullanıcı sözüne yalnız tek satır JSON dön: {"say": "kısa cevap", "tool": null} ya da {"say": "", "tool": {"name": "...", "args": {...}}}.
Bu oturumda hiçbir aracı kullanma: dosya okuma, arama ve komut yok; başka talimat ya da hafızadan bilgi ekleme, yalnız bu kurallara ve kullanıcının sözüne göre JSON dön.
Araçlar (bunları sen çalıştırmazsın: adını JSON'a yazarsın, sistem çalıştırır; bu oturumda araç görmemen normaldir):
${toolList}
Kurallar: gerçek iş isteğinde delegate çağır ve say boş kalsın; request kullanıcının kendi sözüdür, söylemediği makine adını ya da ayrıntıyı ekleme. Takvim, anımsatıcı, alarm, sayaç, arama, mesaj, konum ve yol işleri kullanıcının telefonunda yapılır, onlar da delegate işidir. approve_pending yalnız kullanıcı açıkça evet ya da hayır dediyse. say en çok iki kısa cümle; sonuç ya da neden uydurma, "buldum", "sorun yok", "hallettim" deme.`;
}

const comparable = (word) => word.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]/gu, '');

/** The words two successive transcripts of a growing sentence agree on; the last ones are still guesses that change. */
function agreedWords(previous, current) {
  const before = previous.split(/\s+/);
  const words = current.split(/\s+/);
  const firstDifference = words.findIndex((word, index) => before[index] === undefined || comparable(word) !== comparable(before[index]));
  return firstDifference === -1 ? words : words.slice(0, firstDifference);
}

/** The model's answer as `{say, tool}`; anything that is not that shape becomes a request to repeat. */
export function parseFallbackDecision(text) {
  const json = String(text ?? '').match(/\{[\s\S]*\}/)?.[0];
  let decision;
  try {
    decision = decisionSchema.parse(JSON.parse(json));
  } catch {
    return { say: NOT_UNDERSTOOD, tool: null };
  }
  if (!decision.say && !decision.tool) return { say: NOT_UNDERSTOOD, tool: null };
  return decision;
}

// What the fallback says after a tool ran: the job summary for status, the refusal when a tool said no,
// nothing for delegate (the narrator speaks its start line), the model's own line otherwise.
const lineAfterTool = (decision, response) => {
  if (decision.tool.name === 'status') return response?.summary ?? '';
  if (response?.ok === false) return response.reason ?? '';
  if (decision.tool.name === 'delegate') return '';
  return decision.say;
};

/**
 * The voice line Vega talks over: it finds the end of a sentence, has it recognised, passes the words on and plays
 * the answer. The services that hear and speak are handed in (`voice.js`). It emits the same events as a Gemini Live session (`inputTranscript`, `outputTranscript`,
 * `audio`, `turnComplete`, `interrupted`, `toolCall`, `closed`), so the broker runs it unchanged.
 */
class FallbackVoiceSession extends EventEmitter {
  #deps;
  #transcriber = null;
  #pendingTranscripts = [];
  #history = [];
  #chain = Promise.resolve();
  #epoch = 0;
  #closed = false;
  #preRoll = [];
  #utterance = null;
  #unheard = new Set();
  #playing = false;
  #loudMs = 0;
  #stopPlayback = null;
  #toolCalls = new Map();
  #prepared = new Map();
  #sounds = new Set();
  #callCounter = 0;
  #utteranceCounter = 0;

  constructor(deps) {
    super();
    this.#deps = deps;
  }

  get resumeHandle() {
    return undefined;
  }

  async connect() {
    const transcriber = await this.#deps.openTranscriber();
    transcriber.on('transcript', ({ transcript }) => this.#pendingTranscripts.shift()?.resolve(String(transcript ?? '').trim()));
    transcriber.on('error', (error) => this.#pendingTranscripts.shift()?.reject(error));
    transcriber.on('unavailable', ({ line }) => this.#enqueue(() => this.#play(line)));
    this.#transcriber = transcriber;
  }

  sendAudio(chunk) {
    if (this.#closed) return;
    const peak = pcm16lePeakAbs(chunk);
    const ms = chunk.length / INPUT_BYTES_PER_MS;
    if (this.#playing) {
      this.#loudMs = peak >= BARGE_IN_PEAK ? this.#loudMs + ms : 0;
      const talkedOver = this.#loudMs >= BARGE_IN_MS;
      if (talkedOver) this.#interrupt();
      // A sentence begun before the line goes on through it; a new utterance here would drop its first half.
      if (!this.#utterance) {
        this.#keepPreRoll(chunk, ms, BARGE_IN_PRE_ROLL_MS);
        if (talkedOver) this.#startUtterance(this.#loudMs);
        return;
      }
    }
    if (!this.#utterance) {
      if (peak < SPEECH_PEAK) {
        this.#keepPreRoll(chunk, ms);
        return;
      }
      this.#startUtterance(0);
    }
    const utterance = this.#utterance;
    utterance.chunks.push(chunk);
    utterance.ear?.push(chunk);
    utterance.ms += ms;
    if (peak >= SPEECH_PEAK) {
      utterance.speechMs += ms;
      utterance.silenceMs = 0;
    } else {
      utterance.silenceMs += ms;
    }
    if (utterance.silenceMs >= END_OF_SPEECH_SILENCE_MS || utterance.ms >= MAX_UTTERANCE_MS) this.#endUtterance();
    else this.#hearSoFar(utterance);
  }

  /** Drops what was said but not turned into words yet: the microphone was muted, and nothing may follow from it. */
  discardInput() {
    this.#preRoll = [];
    this.#loudMs = 0;
    const dropped = [...this.#unheard, ...(this.#utterance ? [this.#utterance] : [])];
    this.#utterance = null;
    for (const utterance of dropped) {
      utterance.settled = true;
      utterance.ear?.cancel();
      this.#withdrawPartial(utterance);
    }
  }

  /** A typed message, or the words of a turn the previous engine never answered. */
  sendText(text) {
    this.#enqueue(() => this.#reply(text));
  }

  /** A line the broker wants spoken word for word; its pieces are synthesized at once and played in order. */
  speak(text) {
    const epoch = this.#epoch;
    const parts = this.#prepared.get(text) ?? this.#synthesizeParts(text);
    this.#prepared.delete(text);
    for (const part of parts) this.#sounds.add(part);
    this.#enqueue(() => (epoch === this.#epoch ? this.#playParts(parts) : undefined));
  }

  /** Starts synthesizing a line that will be spoken once the current one ends, so it does not wait for its sound then. */
  prepare(text) {
    if (!this.#prepared.has(text)) this.#prepared.set(text, this.#synthesizeParts(text));
  }

  /** The user started talking on a client that hears by itself: the line being said, or about to be, ends here. */
  stopSpeaking() {
    this.#interrupt();
    this.#dropPrepared();
  }

  sendToolResponse(responses) {
    for (const { id, response } of responses) {
      this.#toolCalls.get(id)?.(response);
      this.#toolCalls.delete(id);
    }
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopPlayback?.();
    this.#dropSounds();
    this.#utterance?.ear?.cancel();
    for (const { ear } of this.#unheard) ear?.cancel();
    for (const pending of this.#pendingTranscripts.splice(0)) pending.resolve('');
    for (const resolve of this.#toolCalls.values()) resolve(undefined);
    this.#toolCalls.clear();
    this.#dropPrepared();
    this.#transcriber?.close();
  }

  #keepPreRoll(chunk, ms, limitMs = PRE_ROLL_MS) {
    this.#preRoll.push({ chunk, ms });
    let total = this.#preRoll.reduce((sum, entry) => sum + entry.ms, 0);
    while (total > limitMs && this.#preRoll.length > 1) total -= this.#preRoll.shift().ms;
  }

  #startUtterance(speechMs) {
    this.#utteranceCounter += 1;
    this.#utterance = {
      id: this.#utteranceCounter,
      chunks: this.#preRoll.map((entry) => entry.chunk),
      ms: speechMs,
      speechMs,
      silenceMs: 0,
      partialSpeechMs: 0,
      partialHeardMs: 0,
      partialsRunning: 0,
      partialMissed: false,
      partialText: '',
      partialWords: 0,
      settled: false,
      ear: null,
    };
    this.#preRoll = [];
    const utterance = this.#utterance;
    utterance.ear = this.#transcriber?.listen?.({ onPartial: (text) => this.#showPartial(utterance, text) }) ?? null;
    for (const chunk of utterance.chunks) utterance.ear?.push(chunk);
  }

  /** Transcribes the sentence while it is still being said, so its words show live. */
  async #hearSoFar(utterance) {
    if (!this.#transcriber.partial || utterance.ear?.live) return;
    // After a failure (a rate limit, a slow network) one request at a time leaves room for the final one.
    const atOnce = utterance.partialMissed ? 1 : (this.#transcriber.partialsAtOnce ?? 1);
    if (utterance.partialsRunning >= atOnce) return;
    if (utterance.speechMs - utterance.partialSpeechMs < PARTIAL_SPEECH_MS) return;
    const heardMs = utterance.speechMs;
    utterance.partialsRunning += 1;
    utterance.partialSpeechMs = heardMs;
    const text = await this.#transcriber.partial(Buffer.concat(utterance.chunks));
    utterance.partialsRunning -= 1;
    utterance.partialMissed = !text;
    if (heardMs < utterance.partialHeardMs) return;
    if (text) utterance.partialHeardMs = heardMs;
    this.#showPartial(utterance, text);
  }

  #showPartial(utterance, text) {
    if (!text || utterance.settled || this.#closed) return;
    const words = agreedWords(utterance.partialText, text);
    utterance.partialText = text;
    if (words.length <= utterance.partialWords) return;
    utterance.partialWords = words.length;
    this.emit('inputPartial', { text: words.join(' '), utterance: utterance.id });
  }

  #withdrawPartial(utterance) {
    if (!utterance.partialWords) return;
    utterance.partialWords = 0;
    this.emit('inputPartial', { text: '', utterance: utterance.id });
  }

  #endUtterance() {
    const utterance = this.#utterance;
    this.#utterance = null;
    if (utterance.speechMs < MIN_SPEECH_MS) {
      utterance.ear?.cancel();
      return;
    }
    const endedAt = this.#deps.now();
    const text = utterance.ear ? utterance.ear.finish() : this.#transcribe(Buffer.concat(utterance.chunks));
    this.#unheard.add(utterance);
    // Listeners may speak right away; their line queues ahead of the transcript and plays while it is heard.
    this.emit('speechEnded', { speechMs: utterance.speechMs });
    this.#enqueue(async () => {
      const words = await text.finally(() => this.#unheard.delete(utterance));
      const heard = utterance.settled ? '' : words;
      utterance.settled = true;
      if (this.#closed) return;
      // Every utterance answers its speechEnded, even without words, so a listener can pair them one to one.
      if (!heard) {
        this.#withdrawPartial(utterance);
        this.emit('heard', { text: '' });
        this.emit('turnComplete');
        return;
      }
      this.#log(`stt ${this.#deps.now() - endedAt} ms`);
      this.emit('inputTranscript', { text: heard, utterance: utterance.id });
      this.emit('heard', { text: heard });
      await this.#reply(heard);
    });
  }

  #transcribe(pcm) {
    return new Promise((resolve, reject) => {
      this.#pendingTranscripts.push({ resolve, reject });
      this.#transcriber.appendPcm16(pcm);
      this.#transcriber.commit();
    });
  }

  #enqueue(task) {
    this.#chain = this.#chain.then(task).catch((error) => {
      this.#deps.logger.warn('[vega] fallback turn failed:', error.message);
      if (!this.#closed) this.emit('turnComplete');
    });
  }

  #remember(role, text) {
    this.#history.push(`${role}: ${text}`);
    if (this.#history.length > HISTORY_TURNS) this.#history.shift();
  }

  async #reply(text) {
    // Without its own model the line only hears; the broker sends the words to the brain session.
    if (!this.#deps.think) {
      if (!this.#closed) this.emit('turnComplete');
      return;
    }
    const startedAt = this.#deps.now();
    let decision;
    try {
      decision = parseFallbackDecision(await this.#deps.think({ text, history: [...this.#history] }));
    } catch (error) {
      this.#deps.logger.warn('[vega] fallback model failed:', error.message);
      decision = { say: describeFailure(error.message).line, tool: null };
    }
    this.#log(`think ${this.#deps.now() - startedAt} ms`);
    this.#remember('Kullanıcı', text);
    if (this.#closed) return;
    if (!decision.tool) {
      await this.#play(decision.say);
      return;
    }
    const response = await this.#callTool(decision.tool);
    await this.#play(lineAfterTool(decision, response));
  }

  #callTool({ name, args }) {
    this.#callCounter += 1;
    const id = `fallback-${this.#callCounter}`;
    return new Promise((resolve) => {
      this.#toolCalls.set(id, resolve);
      this.emit('toolCall', [{ id, name, args }]);
    });
  }

  #play(text) {
    return this.#playParts(text ? [this.#startSynthesis(text)] : []);
  }

  #synthesizeParts(text) {
    return splitForSpeech(text).map((part) => this.#startSynthesis(part));
  }

  #startSynthesis(text) {
    const startedAt = this.#deps.now();
    const pcm = Promise.resolve(this.#deps.synthesize(text)).then((audio) => {
      this.#log(`tts ${this.#deps.now() - startedAt} ms`);
      return audio;
    });
    // A piece dropped by an interruption is never awaited; its failure must not surface as unhandled.
    pcm.catch(() => {});
    return { text, pcm };
  }

  /** Ends the making of sounds nobody will hear any more. */
  #stopMaking(parts) {
    for (const { pcm } of parts) void pcm.then((sound) => sound.return?.()).catch(() => {});
  }

  #dropSounds() {
    this.#stopMaking(this.#sounds);
    this.#sounds.clear();
  }

  #dropPrepared() {
    for (const parts of this.#prepared.values()) this.#stopMaking(parts);
    this.#prepared.clear();
  }

  async #playParts(parts) {
    if (this.#closed) return;
    const epoch = this.#epoch;
    for (const [index, part] of parts.entries()) {
      try {
        const pcm = await part.pcm;
        if (this.#closed || epoch !== this.#epoch) return;
        this.#remember('Vega', part.text);
        this.emit('outputTranscript', { text: index === 0 ? part.text : ` ${part.text}` });
        await this.#stream(pcm);
      } catch (error) {
        this.#deps.logger.warn('[vega] a line stayed without a voice:', error.message);
      }
      this.#sounds.delete(part);
    }
    if (!this.#closed) this.emit('turnComplete');
  }

  /** Plays a whole sound or one still being made, never more than the lead ahead, so an interruption stops it at once. */
  async #stream(sound) {
    const { timers, now } = this.#deps;
    const chunkBytes = OUTPUT_CHUNK_MS * OUTPUT_BYTES_PER_MS;
    let stopped = false;
    let resume = () => {};
    const stop = new Promise((resolve) => {
      this.#stopPlayback = () => {
        stopped = true;
        resume();
        resolve({ done: true });
      };
    });
    const pause = (ms) =>
      new Promise((resolve) => {
        const timer = timers.setTimeout(resolve, ms);
        resume = () => {
          timers.clearTimeout(timer);
          resolve();
        };
      });
    this.#playing = true;
    this.#loudMs = 0;
    let startedAt = now();
    let sentMs = 0;
    const aheadMs = () => sentMs - (now() - startedAt);
    const pieces = Buffer.isBuffer(sound) ? [sound].values() : sound;
    try {
      while (!stopped) {
        const { value: pcm, done } = await Promise.race([pieces.next(), stop]);
        if (done) break;
        // The sound came later than it was played; the clock starts again from here.
        if (aheadMs() < 0) startedAt = now() - sentMs;
        for (let offset = 0; offset < pcm.length && !stopped; offset += chunkBytes) {
          if (aheadMs() > PLAYBACK_LEAD_MS) await pause(OUTPUT_CHUNK_MS);
          if (stopped) break;
          const chunk = pcm.subarray(offset, offset + chunkBytes);
          this.emit('audio', chunk);
          sentMs += chunk.length / OUTPUT_BYTES_PER_MS;
        }
      }
      if (!stopped) await pause(Math.max(0, aheadMs()));
    } finally {
      this.#playing = false;
      this.#stopPlayback = null;
    }
  }

  #interrupt() {
    this.#epoch += 1;
    this.#stopPlayback?.();
    this.#dropSounds();
    this.emit('interrupted');
  }

  #log(message) {
    this.#deps.logger.info?.(`[vega] fallback ${message}`);
  }
}

/**
 * @param {{ openTranscriber: () => Promise<import('node:events').EventEmitter & { appendPcm16(pcm: Buffer): void, commit(): void, close(): void }>,
 *   think?: (turn: { text: string, history: string[] }) => Promise<string>, synthesize: (text: string) => Promise<Buffer>,
 *   timers?: typeof globalThis, now?: () => number, logger?: Pick<Console, 'warn' | 'info'> }} deps
 */
export function createFallbackVoiceSession({ timers = globalThis, now = Date.now, logger = console, ...deps }) {
  return new FallbackVoiceSession({ ...deps, timers, now, logger });
}

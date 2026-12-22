/**
 * Audio pieces of the Vega conversation that are not the microphone itself
 * (capture reuses the dictation recorder): playback of Vega's 24 kHz PCM16
 * voice, a small energy speech detector, and the pre-roll kept while asleep.
 */

const PLAYBACK_RATE = 24_000;
// A reply starts this far ahead of its first frame. Measured 2026-12-21, Vertex and the broker never needed more
// than ~120 ms; what runs the queue dry is a stall of this page's main thread. When that happens mid-reply the
// voice resumes almost at once, since waiting out a doubled lead turned a short stall into a ~1 s hole inside a
// word; the doubled lead (up to the max) is kept for the start of the next reply instead.
const START_LEAD_S = 0.35;
const MAX_LEAD_S = 1.2;
const RESUME_LEAD_S = 0.1;
const UNDERRUN_WINDOW_S = 1.5;
// The speaker's echo outlives the last scheduled sample a little.
const PLAYBACK_TAIL_S = 0.3;
export const MIC_SEGMENT_SAMPLES = 1_600;
/** About 500 ms of 100 ms microphone segments. */
export const PRE_ROLL_SEGMENTS = 5;
// Enough to cover the broker reconnecting to Gemini after a wake.
const WAKE_BUFFER_SEGMENTS = 80;
const SPEECH_THRESHOLD = 0.02;
const SPEECH_ONSET_SEGMENTS = 2;
const SPEECH_HANGOVER_SEGMENTS = 4;

const getAudioContextCtor = (): typeof AudioContext | null => {
  const win: typeof window & { webkitAudioContext?: typeof AudioContext } = window;
  return win.AudioContext ?? win.webkitAudioContext ?? null;
};

/** Root mean square of a PCM16 segment, 0..1. */
export const pcmLevel = (pcm: Int16Array): number => {
  if (pcm.length === 0) return 0;
  let sum = 0;
  for (const sample of pcm) {
    const value = sample / 0x8000;
    sum += value * value;
  }
  return Math.sqrt(sum / pcm.length);
};

/**
 * Says whether a segment belongs to speech: a few loud segments in a row start
 * it, a short quiet tail keeps it going so words are not cut between syllables.
 * `strict` doubles the threshold, for while Vega's own voice comes out of the
 * speaker.
 */
export class SpeechDetector {
  private loudRun = 0;
  private quietRun = 0;
  private speaking = false;

  push(level: number, strict: boolean): boolean {
    const loud = level >= SPEECH_THRESHOLD * (strict ? 2 : 1);
    if (loud) {
      this.loudRun += 1;
      this.quietRun = 0;
      if (this.loudRun >= SPEECH_ONSET_SEGMENTS) this.speaking = true;
    } else {
      this.loudRun = 0;
      this.quietRun += 1;
      if (this.quietRun > SPEECH_HANGOVER_SEGMENTS) this.speaking = false;
    }
    return this.speaking;
  }

  reset(): void {
    this.loudRun = 0;
    this.quietRun = 0;
    this.speaking = false;
  }
}

/**
 * Microphone segments held back while Vega is not listening: the last
 * ~500 ms while asleep, so the first syllables survive the wake, and up to a
 * few seconds once a wake is on its way.
 */
export class PreRollBuffer {
  private segments: Int16Array[] = [];

  push(pcm: Int16Array, waking: boolean): void {
    this.segments.push(pcm);
    const limit = waking ? WAKE_BUFFER_SEGMENTS : PRE_ROLL_SEGMENTS;
    if (this.segments.length > limit) this.segments.splice(0, this.segments.length - limit);
  }

  drain(): Int16Array[] {
    const drained = this.segments;
    this.segments = [];
    return drained;
  }
}

/** Plays Vega's PCM16 24 kHz frames back to back; `flush` drops what is queued. */
export class VegaPlayer {
  private context: AudioContext | null = null;
  private nextStartAt = 0;
  private lead = START_LEAD_S;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private muted = false;
  private closed = false;

  /** Opens the audio output before Vega answers: creating it costs hundreds of ms on the main thread. */
  prepare(): void {
    if (!this.muted) this.ensureContext();
  }

  enqueue(frame: ArrayBuffer): void {
    if (this.muted || frame.byteLength < 2) return;
    const context = this.ensureContext();
    if (!context) return;
    const pcm = new Int16Array(frame, 0, Math.floor(frame.byteLength / 2));
    const buffer = context.createBuffer(1, pcm.length, PLAYBACK_RATE);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < pcm.length; index += 1) channel[index] = pcm[index] / 0x8000;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const now = context.currentTime;
    let startAt = this.nextStartAt;
    if (startAt <= now) {
      const underrun = this.nextStartAt > 0 && now - this.nextStartAt < UNDERRUN_WINDOW_S;
      if (underrun) this.lead = Math.min(MAX_LEAD_S, this.lead * 2);
      startAt = now + (underrun ? RESUME_LEAD_S : this.lead);
    }
    source.start(startAt);
    this.nextStartAt = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
    };
  }

  /** True while Vega's voice is (or was a moment ago) coming out of the speaker. */
  isPlaying(): boolean {
    return this.context !== null && this.nextStartAt > 0 && this.context.currentTime < this.nextStartAt + PLAYBACK_TAIL_S;
  }

  flush(): void {
    for (const source of this.sources) {
      source.onended = null;
      source.stop();
    }
    this.sources.clear();
    this.nextStartAt = 0;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.flush();
  }

  close(): void {
    this.closed = true;
    this.flush();
    void this.context?.close();
    this.context = null;
  }

  private ensureContext(): AudioContext | null {
    if (this.context || this.closed) return this.context;
    const AudioContextCtor = getAudioContextCtor();
    if (!AudioContextCtor) return null;
    this.context = new AudioContextCtor();
    if (this.context.state === 'suspended') void this.context.resume();
    return this.context;
  }
}

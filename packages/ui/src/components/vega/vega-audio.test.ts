import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

import { PRE_ROLL_SEGMENTS, PreRollBuffer, SpeechDetector, VegaPlayer, pcmLevel } from './vega-audio';

const segment = (value: number) => new Int16Array(160).fill(value);

describe('pcmLevel', () => {
  test('is 0 for silence and about 0.5 for a half-scale signal', () => {
    expect(pcmLevel(segment(0))).toBe(0);
    expect(Math.abs(pcmLevel(segment(0x4000)) - 0.5)).toBeLessThan(0.001);
    expect(pcmLevel(new Int16Array(0))).toBe(0);
  });
});

describe('SpeechDetector', () => {
  test('starts after two loud segments and holds through a short pause', () => {
    const detector = new SpeechDetector();
    expect(detector.push(0.1, false)).toBe(false);
    expect(detector.push(0.1, false)).toBe(true);
    for (let index = 0; index < 4; index += 1) expect(detector.push(0, false)).toBe(true);
    expect(detector.push(0, false)).toBe(false);
  });

  test('needs twice the level while Vega speaks', () => {
    const detector = new SpeechDetector();
    detector.push(0.03, true);
    expect(detector.push(0.03, true)).toBe(false);
    detector.push(0.05, true);
    expect(detector.push(0.05, true)).toBe(true);
  });
});

describe('PreRollBuffer', () => {
  test('keeps only the last ~500 ms while asleep and hands them over in order', () => {
    const buffer = new PreRollBuffer();
    for (let index = 0; index < PRE_ROLL_SEGMENTS + 3; index += 1) buffer.push(segment(index), false);
    const drained = buffer.drain();
    expect(drained).toHaveLength(PRE_ROLL_SEGMENTS);
    expect(drained[0]?.[0]).toBe(3);
    expect(buffer.drain()).toEqual([]);
  });

  test('keeps more once a wake is on its way', () => {
    const buffer = new PreRollBuffer();
    for (let index = 0; index < PRE_ROLL_SEGMENTS * 3; index += 1) buffer.push(segment(index), true);
    expect(buffer.drain()).toHaveLength(PRE_ROLL_SEGMENTS * 3);
  });
});

class FakeAudioContext {
  static current: FakeAudioContext | null = null;
  currentTime = 0;
  state = 'running';
  readonly destination = {};
  readonly starts: number[] = [];
  constructor() {
    FakeAudioContext.current = this;
  }
  createBuffer(_channels: number, length: number, rate: number) {
    const data = new Float32Array(length);
    return { duration: length / rate, getChannelData: () => data };
  }
  createBufferSource() {
    const starts = this.starts;
    return { buffer: null, onended: null, connect() {}, stop() {}, start(at: number) { starts.push(at); } };
  }
  resume() {}
  close() {}
}

const toMs = (seconds: number | undefined) => Math.round((seconds ?? NaN) * 1000);

// 100 ms of 24 kHz PCM16.
const frame = () => new ArrayBuffer(4800);

describe('VegaPlayer', () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  beforeAll(() => {
    Object.defineProperty(globalThis, 'window', { value: { AudioContext: FakeAudioContext }, configurable: true, writable: true });
  });
  afterAll(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  test('starts a reply a little ahead so late frames do not stutter, then plays back to back', () => {
    const player = new VegaPlayer();
    player.enqueue(frame());
    player.enqueue(frame());
    const context = FakeAudioContext.current!;
    expect(toMs(context.starts[0])).toBe(350);
    expect(toMs(context.starts[1])).toBe(450);
  });

  test('resumes at once when the queue runs dry in the middle of a reply, and starts the next reply further ahead', () => {
    const player = new VegaPlayer();
    player.enqueue(frame());
    const context = FakeAudioContext.current!;
    context.currentTime = 1.0;
    player.enqueue(frame());
    expect(toMs(context.starts[1])).toBe(1100);
    context.currentTime = 5.0;
    player.enqueue(frame());
    expect(toMs(context.starts[2])).toBe(5700);
  });

  test('opens the audio output when prepared, not when the first reply frame arrives', () => {
    FakeAudioContext.current = null;
    const player = new VegaPlayer();
    player.prepare();
    const prepared = FakeAudioContext.current;
    expect(prepared).not.toBeNull();
    player.enqueue(frame());
    expect(FakeAudioContext.current).toBe(prepared);
  });

  test('counts as playing until shortly after the last scheduled sample', () => {
    const player = new VegaPlayer();
    expect(player.isPlaying()).toBe(false);
    player.enqueue(frame());
    const context = FakeAudioContext.current!;
    context.currentTime = 0.6;
    expect(player.isPlaying()).toBe(true);
    context.currentTime = 0.8;
    expect(player.isPlaying()).toBe(false);
  });

  test('does not count as playing once prepared, before any reply frame, even while the output stays suspended at 0', () => {
    const player = new VegaPlayer();
    player.prepare();
    const context = FakeAudioContext.current!;
    expect(player.isPlaying()).toBe(false);
    context.currentTime = 0.1;
    expect(player.isPlaying()).toBe(false);
  });

  test('does not count as playing right after a flush', () => {
    const player = new VegaPlayer();
    player.enqueue(frame());
    const context = FakeAudioContext.current!;
    context.currentTime = 0.2;
    player.flush();
    expect(player.isPlaying()).toBe(false);
  });

  test('leaves the audio output closed when prepared with the speaker muted or after closing', () => {
    FakeAudioContext.current = null;
    const muted = new VegaPlayer();
    muted.setMuted(true);
    muted.prepare();
    expect(FakeAudioContext.current).toBeNull();

    const closed = new VegaPlayer();
    closed.close();
    closed.prepare();
    closed.enqueue(frame());
    expect(FakeAudioContext.current).toBeNull();
  });
});

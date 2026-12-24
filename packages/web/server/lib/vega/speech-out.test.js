import { describe, expect, it, vi } from 'vitest';

import { createSpeechOut } from './speech-out.js';
import { ACK_LINES } from './spoken-reply.js';
import { createVoiceStages } from './voice-stages.js';

const quiet = { warn() {} };
const collect = async (sound) => {
  if (Buffer.isBuffer(sound)) return sound.toString();
  const pieces = [];
  for await (const piece of sound) pieces.push(piece);
  return Buffer.concat(pieces).toString();
};

const setup = ({ first, warms = true, firstSoundMs, now }) => {
  const speakFirst = vi.fn(first);
  const speakLocal = vi.fn(async function* (text) {
    yield Buffer.from(`local:${text}`);
  });
  const stages = [
    { id: 'first', label: 'İlk' },
    { id: 'local', label: 'yerel ses' },
  ];
  const voiceStages = createVoiceStages({ title: 'Konuşma', stages: () => stages, now });
  const speechOut = createSpeechOut({ voiceStages, voices: { first: { speak: speakFirst, warms, firstSoundMs }, local: { speak: speakLocal, warms: true } }, logger: quiet });
  return { speechOut, speakFirst, speakLocal, voiceStages };
};

const says = async function* (text) {
  yield Buffer.from(`first:${text}`);
};

describe('createSpeechOut', () => {
  it('caches the warmed lines and only those', async () => {
    const { speechOut, speakFirst } = setup({ first: says });
    await speechOut.warm(ACK_LINES);
    expect(speakFirst).toHaveBeenCalledTimes(ACK_LINES.length);
    expect(speechOut.speak(ACK_LINES[0])).toEqual(Buffer.from(`first:${ACK_LINES[0]}`));
    await collect(speechOut.speak('Bir cevap.'));
    await collect(speechOut.speak('Bir cevap.'));
    expect(speakFirst).toHaveBeenCalledTimes(ACK_LINES.length + 2);
  });

  it('starts before anyone listens', () => {
    const { speechOut, speakFirst } = setup({ first: says });
    speechOut.speak('Selam.');
    expect(speakFirst).toHaveBeenCalledOnce();
  });

  it('hands a line without a first sound to the next voice', async () => {
    const { speechOut } = setup({
      firstSoundMs: 30,
      // eslint-disable-next-line require-yield
      first: async function* (_text, signal) {
        await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      },
    });
    expect(await collect(speechOut.speak('Bir.'))).toBe('local:Bir.');
  });

  it('leaves the rest of a half-read line to the screen', async () => {
    const { speechOut, speakLocal, voiceStages } = setup({
      first: async function* () {
        yield Buffer.from('yarım');
        throw new Error('gone');
      },
    });
    expect(await collect(speechOut.speak('Bir.'))).toBe('yarım');
    expect(speakLocal).not.toHaveBeenCalled();
    expect(voiceStages.status().stage).toBe('local');
  });

  it('stops the making without blaming the voice', async () => {
    let aborted = false;
    const { speechOut, voiceStages } = setup({
      first: async function* (_text, signal) {
        yield Buffer.from('a');
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        aborted = true;
        signal.throwIfAborted();
      },
    });
    const sound = speechOut.speak('Uzun.');
    await sound.next();
    await sound.return();
    await vi.waitFor(() => expect(aborted).toBe(true));
    expect(voiceStages.status().note).toBeNull();
  });

  it('keeps the warmed lines of the local voice for when the first cannot speak, and warms them in the first voice later', async () => {
    let clock = 0;
    const { speechOut, speakFirst, speakLocal } = setup({
      now: () => clock,
      // eslint-disable-next-line require-yield
      first: async function* () {
        throw new Error('no connection');
      },
    });
    await speechOut.warm(ACK_LINES);
    expect(speakLocal).toHaveBeenCalledTimes(ACK_LINES.length);
    clock = 5000;
    expect(speechOut.speak(ACK_LINES[0])).toEqual(Buffer.from(`local:${ACK_LINES[0]}`));
    expect(speakLocal).toHaveBeenCalledTimes(ACK_LINES.length);
    clock = 60_000;
    speakFirst.mockImplementation(says);
    await speechOut.warm(ACK_LINES);
    expect(speechOut.speak(ACK_LINES[0])).toEqual(Buffer.from(`first:${ACK_LINES[0]}`));
  });

  it('does not warm a voice that is not to be warmed', async () => {
    const { speechOut, speakFirst } = setup({ first: says, warms: false });
    await speechOut.warm(ACK_LINES);
    expect(speakFirst).not.toHaveBeenCalled();
  });
});

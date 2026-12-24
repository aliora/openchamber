/** Starts reading at once and keeps what arrives, so a line waiting its turn already has its sound; `return` stops the making. */
const readAhead = (source, stop) => {
  const pieces = [];
  let wake = () => {};
  let ended = false;
  let failure = null;
  void (async () => {
    try {
      for await (const piece of source) {
        pieces.push(piece);
        wake();
      }
    } catch (error) {
      failure = error;
    }
    ended = true;
    wake();
  })();
  return {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next() {
      while (pieces.length === 0 && !ended) {
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
      if (pieces.length > 0) return { value: pieces.shift(), done: false };
      if (failure) throw failure;
      return { value: undefined, done: true };
    },
    async return() {
      pieces.length = 0;
      stop();
      return { value: undefined, done: true };
    },
  };
};

/**
 * Speech for Vega's lines through the voices in their order: a voice that fails before its first sound hands the line
 * to the next one. Only the lines warmed up front (the acknowledgements) are cached, each voice's own apart, so brain replies do not grow memory.
 *
 * @param {{ voiceStages: ReturnType<typeof import('./voice-stages.js').createVoiceStages>,
 *   voices: Record<string, { speak: (text: string, signal: AbortSignal) => AsyncIterable<Buffer>, warms?: boolean, firstSoundMs?: number }>,
 *   logger?: Pick<Console, 'warn'> }} options
 */
export function createSpeechOut({ voiceStages, voices, logger = console }) {
  const cache = new Map();
  const cacheKey = (stage, text) => JSON.stringify([stage.id, stage.setup?.(), text]);
  const cached = (stage, text) => cache.get(cacheKey(stage, text));

  const speakWith = async function* (voice, text, signal) {
    if (!voice.firstSoundMs) {
      yield* voice.speak(text, signal);
      return;
    }
    const late = new AbortController();
    const timer = setTimeout(() => late.abort(new Error('no sound in time')), voice.firstSoundMs);
    try {
      for await (const piece of voice.speak(text, AbortSignal.any([signal, late.signal]))) {
        clearTimeout(timer);
        yield piece;
      }
    } finally {
      clearTimeout(timer);
    }
  };

  const streamed = async function* (text, signal) {
    const tried = new Set();
    let failure = null;
    for (;;) {
      const stage = voiceStages.pick(tried);
      if (!stage) throw failure ?? new Error('no voice can speak');
      tried.add(stage.id);
      const ready = cached(stage, text);
      if (ready) {
        yield ready;
        return;
      }
      let started = false;
      try {
        for await (const piece of speakWith(voices[stage.id], text, signal)) {
          started = true;
          yield piece;
        }
        voiceStages.worked(stage.id);
        return;
      } catch (error) {
        if (signal.aborted) return;
        logger.warn(`[vega] ${stage.label} could not speak:`, error.message);
        voiceStages.failed(stage.id, error);
        // Half a sentence is already out; saying it again in another voice is worse than leaving the rest to the screen.
        if (started) return;
        failure = error;
      }
    }
  };

  const warmWith = async (stage, lines) => {
    for (const line of lines) {
      if (cached(stage, line)) continue;
      const pieces = [];
      for await (const piece of speakWith(voices[stage.id], line, new AbortController().signal)) pieces.push(piece);
      voiceStages.worked(stage.id);
      cache.set(cacheKey(stage, line), Buffer.concat(pieces));
    }
  };

  return {
    /** The line's sound: a Buffer when it is cached, otherwise its pieces as they are made. */
    speak(text) {
      const stage = voiceStages.pick();
      const ready = stage && cached(stage, text);
      if (ready) return ready;
      const stop = new AbortController();
      return readAhead(streamed(text, stop.signal), () => stop.abort());
    },
    /** A voice that fails leaves the lines to the next one, so they are ready in the voice that speaks from here on. */
    async warm(lines) {
      const tried = new Set();
      let failure = null;
      for (;;) {
        const stage = voiceStages.pick(tried);
        if (!stage) throw failure ?? new Error('no voice can speak');
        if (!voices[stage.id].warms) return;
        tried.add(stage.id);
        try {
          await warmWith(stage, lines);
          return;
        } catch (error) {
          voiceStages.failed(stage.id, error);
          failure = error;
        }
      }
    },
  };
}

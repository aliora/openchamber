// A rate-limited or failing Gemini is not asked again for every sentence; the local voice speaks meanwhile.
const PRIMARY_RETRY_AFTER_MS = 60 * 1000;

/** Starts reading at once and keeps what arrives, so a line waiting its turn already has its sound. */
const readAhead = (source) => {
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
  return (async function* pull() {
    for (;;) {
      if (pieces.length > 0) yield pieces.shift();
      else if (failure) throw failure;
      else if (ended) return;
      else
        await new Promise((resolve) => {
          wake = resolve;
        });
    }
  })();
};

/**
 * Speech for Vega's lines: Gemini first, the local voice when Gemini fails or is missing. Only the lines warmed
 * up front (the acknowledgements) are cached, so brain replies do not grow memory. Those of the local voice are kept
 * apart: they are used only when Gemini cannot speak.
 */
export function createSpeechOut({ primary, primaryStream, fallback, onFallback = () => {}, now = Date.now }) {
  const cache = new Map();
  const localCache = new Map();
  let primaryRetryAt = 0;
  let fellBack = false;

  /** The local voice may still be downloading; a pause for Gemini must not leave the line without any voice. */
  const useFallback = async (reason, text) => {
    let pcm;
    try {
      pcm = localCache.get(text) ?? (await fallback(text));
    } catch (error) {
      if (!primary) throw error;
      return { pcm: await primary(text), primary: true };
    }
    if (!fellBack) {
      fellBack = true;
      onFallback(reason);
    }
    return { pcm, primary: false };
  };

  const fresh = async (text) => {
    if (!primary) return useFallback('no Gemini text-to-speech', text);
    if (now() < primaryRetryAt) return useFallback('Gemini text-to-speech is paused', text);
    try {
      return { pcm: await primary(text), primary: true };
    } catch (error) {
      primaryRetryAt = now() + PRIMARY_RETRY_AFTER_MS;
      return useFallback(error.message, text);
    }
  };

  const streamed = async function* (text) {
    if (!primaryStream || now() < primaryRetryAt) {
      yield (await fresh(text)).pcm;
      return;
    }
    let started = false;
    try {
      for await (const piece of primaryStream(text)) {
        started = true;
        yield piece;
      }
    } catch (error) {
      primaryRetryAt = now() + PRIMARY_RETRY_AFTER_MS;
      // Half a sentence is already out; saying it again in another voice is worse than leaving the rest to the screen.
      if (!started) yield (await useFallback(error.message, text)).pcm;
    }
  };

  return {
    /** The line's sound: a Buffer when it is cached, otherwise its pieces as they are made. */
    speak(text) {
      return cache.get(text) ?? readAhead(streamed(text));
    },
    async synthesize(text) {
      return cache.get(text) ?? (await fresh(text)).pcm;
    },
    async warm(lines) {
      if (!primary) return;
      await Promise.all(
        lines.map(async (line) => {
          if (cache.has(line)) return;
          const result = await fresh(line);
          (result.primary ? cache : localCache).set(line, result.pcm);
        }),
      );
    },
  };
}

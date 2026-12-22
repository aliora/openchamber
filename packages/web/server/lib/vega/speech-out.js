// A rate-limited or failing Gemini is not asked again for every sentence; the local voice speaks meanwhile.
const PRIMARY_RETRY_AFTER_MS = 60 * 1000;

/**
 * Speech for Vega's lines: Gemini first, the local voice when Gemini fails or is missing. Only the lines warmed
 * up front (the acknowledgements) are cached, so brain replies do not grow memory.
 */
export function createSpeechOut({ primary, fallback, onFallback = () => {}, now = Date.now }) {
  const cache = new Map();
  let primaryRetryAt = 0;
  let fellBack = false;

  const useFallback = (reason, text) => {
    if (!fellBack) {
      fellBack = true;
      onFallback(reason);
    }
    return fallback(text);
  };

  const fresh = async (text) => {
    if (!primary) return { pcm: await useFallback('no Gemini text-to-speech', text), primary: false };
    if (now() < primaryRetryAt) return { pcm: await fallback(text), primary: false };
    try {
      return { pcm: await primary(text), primary: true };
    } catch (error) {
      primaryRetryAt = now() + PRIMARY_RETRY_AFTER_MS;
      return { pcm: await useFallback(error.message, text), primary: false };
    }
  };

  return {
    async synthesize(text) {
      return cache.get(text) ?? (await fresh(text)).pcm;
    },
    async warm(lines) {
      if (!primary) return;
      await Promise.all(
        lines.map(async (line) => {
          if (cache.has(line)) return;
          const result = await fresh(line);
          if (result.primary) cache.set(line, result.pcm);
        }),
      );
    },
  };
}

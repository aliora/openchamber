// A sentence ends after 20 s at the latest; 16 kHz PCM16.
const MAX_SENTENCE_BYTES = 30 * 32000;

/**
 * Hearing for a client that finds the sentences itself: the address of one ElevenLabs connection, so its sound goes
 * there directly, or its sound through this machine to Google. The words go back to the client, which sends the
 * sentence. Neither key leaves this machine.
 *
 * @param {{ ticket: () => Promise<string>, openGoogle: (handlers: { onPartial: (text: string) => void, onFail: (error: Error) => void }) => object,
 *   send: (message: object) => void }} options
 */
export function createPhoneHearing({ ticket, openGoogle, send }) {
  let sentence = null;
  const finishing = new Set();
  let drops = 0;

  const refuse = (type, id, error) => send({ type, id, error: { account: Boolean(error.account), reason: error.reason ?? null } });
  const dropOpen = () => {
    sentence?.ear?.cancel();
    sentence = null;
  };

  return {
    async token(id) {
      const askedAfter = drops;
      try {
        const url = await ticket();
        if (drops === askedAfter) send({ type: 'hearing.token', id, url });
      } catch (error) {
        if (drops === askedAfter) refuse('hearing.token', id, error);
      }
    },
    start(id) {
      dropOpen();
      const started = { id, bytes: 0, ear: null };
      sentence = started;
      try {
        started.ear = openGoogle({
          onPartial() {},
          onFail(error) {
            if (sentence !== started) return;
            sentence = null;
            refuse('hearing.text', id, error);
          },
        });
      } catch (error) {
        sentence = null;
        refuse('hearing.text', id, error);
      }
    },
    /** Sound after the sentence was dropped or ended is not heard by anyone. */
    audio(pcm) {
      if (!sentence) return;
      sentence.bytes += pcm.length;
      if (sentence.bytes > MAX_SENTENCE_BYTES) dropOpen();
      else sentence.ear.push(pcm);
    },
    async end(id) {
      if (sentence?.id !== id) return;
      const ended = sentence;
      sentence = null;
      finishing.add(ended);
      try {
        const text = await ended.ear.finish();
        if (finishing.has(ended)) send({ type: 'hearing.text', id, text });
      } catch (error) {
        if (finishing.has(ended)) refuse('hearing.text', id, error);
      } finally {
        finishing.delete(ended);
      }
    },
    cancel(id) {
      if (sentence?.id === id) dropOpen();
      for (const ended of finishing) {
        if (ended.id !== id) continue;
        finishing.delete(ended);
        ended.ear.cancel();
      }
    },
    /** Nothing more goes out and nothing comes back: open and ended sentences, and an address still being asked for. */
    drop() {
      drops += 1;
      dropOpen();
      for (const { ear } of finishing) ear.cancel();
      finishing.clear();
    },
  };
}

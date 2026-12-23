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

  const refuse = (type, id, error) => send({ type, id, error: { account: Boolean(error.account), reason: error.reason ?? null } });
  const drop = () => {
    sentence?.ear?.cancel();
    sentence = null;
  };

  return {
    async token(id) {
      try {
        send({ type: 'hearing.token', id, url: await ticket() });
      } catch (error) {
        refuse('hearing.token', id, error);
      }
    },
    start(id) {
      drop();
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
      if (sentence.bytes > MAX_SENTENCE_BYTES) drop();
      else sentence.ear.push(pcm);
    },
    async end(id) {
      if (sentence?.id !== id) return;
      const { ear } = sentence;
      sentence = null;
      try {
        send({ type: 'hearing.text', id, text: await ear.finish() });
      } catch (error) {
        refuse('hearing.text', id, error);
      }
    },
    drop,
  };
}

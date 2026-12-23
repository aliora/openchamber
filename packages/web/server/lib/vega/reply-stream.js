const HANDOFF = /<devret>([\s\S]*?)(?:<\/devret>|$)/;
// A sentence is whole once something follows it; "3.5" and a reply cut mid-word are not.
const WHOLE_SENTENCE = /^\s*[\s\S]*?[.!?…]+(?=\s|<)/u;

/** Cuts a streamed reply into sentences as they complete; the `<devret>` block is held back and never spoken. */
export function createReplyStream(onSentence) {
  let text = '';
  let taken = 0;

  const speechEnd = () => {
    const tag = text.indexOf('<');
    return tag === -1 ? text.length : tag;
  };
  const emit = (sentence) => {
    const spoken = sentence.trim();
    if (spoken) onSentence(spoken);
  };

  return {
    push(delta) {
      text += delta;
      // One character past the speech is kept, so a tag right after the full stop ends the sentence too.
      for (;;) {
        const sentence = text.slice(taken, speechEnd() + 1).match(WHOLE_SENTENCE)?.[0];
        if (!sentence) return;
        taken += sentence.length;
        emit(sentence);
      }
    },
    finish() {
      emit(text.slice(taken, speechEnd()));
      taken = text.length;
      return { text, handoff: text.match(HANDOFF)?.[1].trim() || null };
    },
  };
}

import { sleepTag } from './nap-words.js';
import { questionHead, takeQuestion } from './questions.js';

const HANDOFF = /<devret>([\s\S]*?)(?:<\/devret>|$)/;
// A sentence is whole once something follows it; "3.5" and a reply cut mid-word are not.
const WHOLE_SENTENCE = /^\s*[\s\S]*?[.!?…]+(?=\s|<)/u;

/**
 * Cuts a streamed reply into sentences as they complete; the `<devret>` block is held back and never spoken.
 * The question of a `<soru>` block is a sentence too, marked `asks`; its options are read from `finish()`, which also
 * tells as `sleeps` that the reply has the tag that puts Vega to sleep.
 */
export function createReplyStream(onSentence) {
  let text = '';
  let taken = 0;
  let asked = false;

  const speechEnd = () => {
    const tag = text.indexOf('<');
    return tag === -1 ? text.length : tag;
  };
  const emit = (sentence) => {
    const spoken = sentence.trim();
    if (spoken) onSentence(spoken);
  };
  const emitRest = () => {
    emit(text.slice(taken, speechEnd()));
    taken = Math.max(taken, speechEnd());
  };
  const ask = (question) => {
    asked = true;
    emitRest();
    onSentence(question, { asks: true });
  };
  const handsOver = () => text.includes('<devret>');

  return {
    push(delta) {
      text += delta;
      // One character past the speech is kept, so a tag right after the full stop ends the sentence too.
      for (;;) {
        const sentence = text.slice(taken, speechEnd() + 1).match(WHOLE_SENTENCE)?.[0];
        if (!sentence) break;
        taken += sentence.length;
        emit(sentence);
      }
      const head = asked || handsOver() ? null : questionHead(text);
      if (head) ask(head);
    },
    finish() {
      const handoff = text.match(HANDOFF)?.[1].trim() || null;
      // A reply that hands work over waits for that work, not for an answer.
      const question = handoff ? null : takeQuestion(text).question;
      if (question && !asked) ask(question.text);
      else emitRest();
      taken = text.length;
      const sleeps = sleepTag(text);
      return { text, handoff, ...(question ? { question } : {}), ...(sleeps ? { sleeps } : {}) };
    },
  };
}

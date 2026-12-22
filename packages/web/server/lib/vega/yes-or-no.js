// Only a clear yes or no decides a permission; anything longer is a request for the brain.
const SPOKEN_DECISIONS = new Map([
  ...['evet', 'evet onayla', 'onayla', 'onaylıyorum', 'izin ver', 'evet izin ver'].map((words) => [words, 'approve']),
  ...['hayır', 'hayır reddet', 'reddet', 'reddediyorum', 'izin verme', 'onaylama'].map((words) => [words, 'deny']),
]);

export const spokenDecision = (sentence) => SPOKEN_DECISIONS.get(sentence.toLocaleLowerCase('tr').replace(/[.,!?]/g, '').trim());

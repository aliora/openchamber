import { words } from './grounding.js';

const DRIFT_RATIO = 0.25;
const SPOKEN_NUMBER = /^(?:sifir|bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on|yirmi|otuz|kirk|elli|altmis|yetmis|seksen|doksan|yuz|bin)/;

const counts = (list) => {
  const map = new Map();
  for (const word of list) map.set(word, (map.get(word) ?? 0) + 1);
  return map;
};

const unmatched = (from, against) => {
  const left = counts(against);
  let missing = 0;
  for (const word of from) {
    const remaining = left.get(word) ?? 0;
    if (remaining > 0) left.set(word, remaining - 1);
    else missing += 1;
  }
  return missing;
};

// A capitalized word that does not open a sentence: a host, project or person name.
const properNames = (text) =>
  String(text)
    .split(/\s+/)
    .filter((token, index, tokens) => index > 0 && !/[.!?:]$/.test(tokens[index - 1]) && /^[A-ZÇĞİÖŞÜ]/.test(token))
    .flatMap((token) => words(token).slice(0, 1));

/**
 * Compares a line Gemini was asked to read with what it said, word by word after folding case, punctuation and
 * Turkish letters. Drift is more than a quarter of the words added or left out, or a number or a name changed.
 */
export function compareReading(expected, said) {
  const expectedWords = words(expected);
  const saidWords = words(said);
  const base = Math.max(expectedWords.length, 1);
  const added = unmatched(saidWords, expectedWords) / base;
  const removed = unmatched(expectedWords, saidWords) / base;
  const saidSet = new Set(saidWords);
  const expectedNumbers = expectedWords.filter((word) => /\d/.test(word));
  const numbersSpokenAsWords = saidWords.some((word) => SPOKEN_NUMBER.test(word));
  const numberChanged =
    saidWords.some((word) => /\d/.test(word) && !expectedWords.includes(word)) ||
    (expectedNumbers.some((word) => !saidSet.has(word)) && !numbersSpokenAsWords);
  const nameChanged = properNames(expected).some((name) => !saidSet.has(name));
  const reasons = [];
  if (added > DRIFT_RATIO) reasons.push('added');
  if (removed > DRIFT_RATIO) reasons.push('removed');
  if (numberChanged) reasons.push('number');
  if (nameChanged) reasons.push('name');
  return { drift: reasons.length > 0, reasons, added, removed };
}

/** Said right after the user's turn while the brain works; synthesized once per wake and then played from memory. */
export const ACK_LINES = ['Bakıyorum, bir saniye.', 'Tamam, bakıyorum.', 'Hemen bakıyorum.', 'Anladım, bir saniye.'];

const SCREEN_BLOCK = /<ekran>([\s\S]*?)(?:<\/ekran>|$)/g;
const ON_SCREEN = 'ekranda';
// `\b` does not see Turkish letters as word characters, so word edges are spelled out.
const EDGE = '(?<![\\p{L}\\p{N}])';
const END = '(?![\\p{L}\\p{N}])';
const TRAILING = `[^\\s.,;:!?)"'\`]`;

const CODE_BLOCK = /```[\s\S]*?(?:```|$)/gu;
const TABLE_LINE = /^\s*\|.*\|\s*$/u;
const URL = new RegExp(`https?:\\/\\/[^\\s]*${TRAILING}`, 'gu');
const PATH = new RegExp(
  `${EDGE}(?:~\\/|\\.{1,2}\\/|(?<![\\S])\\/)[^\\s]*${TRAILING}|${EDGE}[\\w.-]+(?:\\/[\\w.-]+)+\\.[A-Za-z0-9]+${END}`,
  'gu',
);
const HASH = new RegExp(`${EDGE}(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,40}${END}`, 'gu');
const INLINE_CODE = /`([^`\n]*)`/gu;
const HTML_TAG = /<\/?[a-z][^<>]*>/giu;
const HEADING = /^\s*#{1,6}\s+(.*)$/u;
const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/u;
const QUOTE_MARKER = /^\s*>\s?/u;
const EMPHASIS = /\*\*|__|\*/gu;
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;
const FIRST_SENTENCE = /^[\s\S]*?[.!?…](?=\s|$)/u;

/** The reply's spoken part and its `<ekran>` blocks; an unclosed block runs to the end of the reply. */
export function splitReply(text) {
  const screen = [];
  const speech = String(text ?? '').replace(SCREEN_BLOCK, (_, block) => {
    screen.push(block.trim());
    return ' ';
  });
  return { speech: speech.trim(), screen: screen.filter(Boolean).join('\n\n') };
}

const replaceAll = (text, pattern, replacement, kind, removed) =>
  text.replace(pattern, (...match) => {
    removed.add(kind);
    return typeof replacement === 'function' ? replacement(...match) : replacement;
  });

const dropTables = (text, removed) => {
  const lines = [];
  for (const line of text.split('\n')) {
    if (!TABLE_LINE.test(line)) lines.push(line);
    else if (lines.at(-1) !== ON_SCREEN) {
      removed.add('table');
      lines.push(ON_SCREEN);
    }
  }
  return lines.join('\n');
};

const inlineCode = (content, removed) => {
  if (new RegExp(`^(?:${PATH.source})$`, 'u').test(content)) {
    removed.add('path');
    return ON_SCREEN;
  }
  if (new RegExp(`^(?:${HASH.source})$`, 'u').test(content)) {
    removed.add('hash');
    return ON_SCREEN;
  }
  removed.add('markdown');
  return content;
};

const plainLine = (line, removed) => {
  const heading = line.match(HEADING);
  let plain = line;
  if (heading) plain = /[.!?:]$/u.test(heading[1].trim()) ? heading[1] : `${heading[1].trim()}.`;
  plain = plain.replace(QUOTE_MARKER, '').replace(LIST_MARKER, '').replace(EMPHASIS, '');
  if (plain !== line) removed.add('markdown');
  return plain;
};

/**
 * A safety net for the brain's spoken part: what cannot be said aloud (code, tables, links, paths, hashes)
 * becomes "ekranda"; markdown, HTML tags and emoji are dropped. `removed` names what the brain leaked.
 */
export function sanitizeSpeech(text) {
  const removed = new Set();
  let spoken = replaceAll(String(text ?? ''), CODE_BLOCK, ` ${ON_SCREEN} `, 'code', removed);
  spoken = replaceAll(spoken, HTML_TAG, ' ', 'html', removed);
  spoken = dropTables(spoken, removed);
  spoken = replaceAll(spoken, URL, ON_SCREEN, 'url', removed);
  spoken = spoken.replace(INLINE_CODE, (_, content) => inlineCode(content, removed));
  spoken = replaceAll(spoken, PATH, ON_SCREEN, 'path', removed);
  spoken = replaceAll(spoken, HASH, ON_SCREEN, 'hash', removed);
  spoken = spoken
    .split('\n')
    .map((line) => plainLine(line, removed))
    .join(' ');
  spoken = replaceAll(spoken, EMOJI, '', 'emoji', removed);
  spoken = spoken
    .replace(new RegExp(`${ON_SCREEN}(?:\\s+${ON_SCREEN})+`, 'gu'), ON_SCREEN)
    .replace(/\s+/gu, ' ')
    .trim();
  return { text: spoken, removed: [...removed] };
}

/** The first sentence alone and the rest as one piece: the first audio comes sooner, with few requests. */
export function splitForSpeech(text) {
  const trimmed = String(text ?? '').trim();
  const first = trimmed.match(FIRST_SENTENCE)?.[0];
  const rest = first ? trimmed.slice(first.length).trim() : '';
  return rest ? [first, rest] : [trimmed].filter(Boolean);
}

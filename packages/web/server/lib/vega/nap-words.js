import { words } from './turkish-words.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Both names Vega answers to, and how speech recognition writes them when it mishears them. No everyday word is among them. */
const NAMES = new Set([
  'vega', 'vegaa', 'vegas', 'veka', 'weka', 'wega', 'vego', 'vegan', 'bega', 'beka', 'vegam', 'vegacim', 'mega',
  'vex', 'vexx', 'veks', 'vecks', 'vek', 'wex', 'weks', 'wek', 'bex', 'beks', 'fex', 'feks', 'vexim', 'veksim', 'vexcim', 'vexcigim',
]);
const FILLERS = new Set(['hey', 'hadi', 'haydi', 'tamam', 'peki', 'ok', 'okay', 'lutfen', 'artik', 'simdi', 'sen', 'biraz', 'bakalim', 'canim', 'ya', 'hemen', 've']);

/** What Turkish puts behind the name, joined to it or left loose by an apostrophe. */
const NAME_SUFFIXES = ['yi', 'ya', 'ye', 'nin', 'da', 'dan', 'yla', 'i', 'e', 'in', 'te', 'ten', 'le'];

const SLEEP_PHRASES = new Set([
  'uyu', 'uyuu', 'uyuuu', 'u yu', 'uyuy', 'git uyu', 'uyu uyu', 'uyusana', 'uyuyabilirsin', 'uyuya bilirsin', 'uyuyabilir misin', 'uyumaya basla', 'uyumaya gec', 'uyku modu',
  'uyku moduna gec', 'uyku moduna gir', 'uyku modunu ac', 'uyku moduna gecebilirsin', 'uykuya gec', 'uykuya dal', 'uykuya gir', 'uykuya yat',
]);
const WAKE_PHRASES = new Set(['uyan', 'uyann', 'u yan', 'uyan uyan', 'uyansana', 'uyanabilirsin', 'uyan bilirsin', 'uyanir misin', 'uyanabilir misin', 'uykudan uyan', 'uyku modundan cik', 'uyku modunu kapat']);
/** Real words of their own that the order is misheard as; they count only together with the name. */
const SLEEP_MISHEARD = new Set(['oyu', 'uyo', 'uy', 'uyur', 'uyum', 'huyu', 'suyu', 'uyut']);
const WAKE_MISHEARD = new Set(['uyar', 'oyan', 'uyen', 'ayan', 'uya', 'duyan']);

const UNITS = { bir: 1, iki: 2, uc: 3, dort: 4, bes: 5, alti: 6, yedi: 7, sekiz: 8, dokuz: 9 };
const TENS = { on: 10, yirmi: 20, otuz: 30, kirk: 40, elli: 50 };
const NOT_BEFORE_UNTIL = {
  bire: 'bir', birde: 'bir', ikiye: 'iki', uce: 'uc', dorde: 'dort', bese: 'bes', altiya: 'alti', yediye: 'yedi', sekize: 'sekiz', dokuza: 'dokuz',
  ona: 'on', yirmiye: 'yirmi', otuza: 'otuz', kirka: 'kirk', elliye: 'elli', bucuga: 'bucuk', yarima: 'yarim',
};
const NUMBER_SUFFIX = /^(\d+)(?:ye|ya|e|a)$/;
const LOOSE_SUFFIXES = new Set(['ye', 'ya', 'e', 'a']);
const NAMED_HOURS = { sabaha: 8, oglene: 12, oglen: 12, ogle: 12, aksama: 18, yarisina: 0 };
const DAY_PARTS = { sabah: 'am', ogleden: 'pm', aksam: 'pm', gece: 'night' };

/** Reads one number from the start of the list: its value and how many words it took. */
const readNumber = (list) => {
  const [first, second] = list;
  if (/^\d{1,4}$/.test(first ?? '')) return { value: Number(first), length: 1 };
  if (TENS[first] && UNITS[second]) return { value: TENS[first] + UNITS[second], length: 2 };
  const value = TENS[first] ?? UNITS[first];
  return value ? { value, length: 1 } : null;
};

/** The whole list as a length of time in ms, or null. */
const readDuration = (list) => {
  if (list.join(' ') === 'yarim saat') return HOUR_MS / 2;
  if (list.join(' ') === 'ceyrek saat') return HOUR_MS / 4;
  let rest = list;
  let total = 0;
  while (rest.length > 0) {
    const number = readNumber(rest);
    if (!number) return null;
    rest = rest.slice(number.length);
    const half = rest[0] === 'bucuk';
    if (half) rest = rest.slice(1);
    const unit = { saat: HOUR_MS, saatlik: HOUR_MS, sa: HOUR_MS, dakika: MINUTE_MS, dakikalik: MINUTE_MS, dk: MINUTE_MS }[rest[0]];
    if (!unit) return null;
    total += (number.value + (half ? 0.5 : 0)) * unit;
    rest = rest.slice(1);
  }
  return total > 0 && total <= DAY_MS ? total : null;
};

/** "yedi", "yedi bucuk", "19 30", "yedi kirk bes" as hour and minute. */
const readClock = (list) => {
  const hour = readNumber(list);
  if (!hour || hour.value > 24) return null;
  const rest = list.slice(hour.length);
  if (rest.length === 0) return { hour: hour.value, minute: 0 };
  if (rest.length === 1 && rest[0] === 'bucuk') return { hour: hour.value, minute: 30 };
  if (rest.length === 1 && rest[0] === '00') return { hour: hour.value, minute: 0 };
  const minute = readNumber(rest);
  return minute && minute.length === rest.length && minute.value < 60 ? { hour: hour.value, minute: minute.value } : null;
};

const at = (from, days, hour, minute) => {
  const day = new Date(from);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + days, hour, minute).getTime();
};

/** The words before "kadar" as the next moment that clock shows, or null. Without a part of the day, 7 is whichever 7 comes first. */
const readUntil = (list, from) => {
  let rest = list.map((word) => NOT_BEFORE_UNTIL[word] ?? word.replace(NUMBER_SUFFIX, '$1'));
  if (rest.length > 1 && LOOSE_SUFFIXES.has(rest.at(-1))) rest = rest.slice(0, -1);
  const tomorrow = rest[0] === 'yarin';
  if (tomorrow) rest = rest.slice(1);
  let part = null;
  if (rest.length > 1 && DAY_PARTS[rest[0]]) {
    part = DAY_PARTS[rest[0]];
    rest = rest.slice(rest[0] === 'ogleden' && rest[1] === 'sonra' ? 2 : 1);
  }
  if (rest[0] === 'saat') rest = rest.slice(1);
  let hours;
  let minute = 0;
  if (rest.length === 1 && rest[0] in NAMED_HOURS) hours = [NAMED_HOURS[rest[0]]];
  else {
    const clock = readClock(rest);
    if (!clock) return null;
    minute = clock.minute;
    const { hour } = clock;
    // "09:00" is written like that only on a 24 hour clock.
    if (hour > 12 || rest[0].startsWith('0')) hours = [hour % 24];
    else if (part === 'am') hours = [hour];
    else if (part === 'pm') hours = [hour === 12 ? 12 : hour + 12];
    else if (part === 'night') hours = [hour === 12 ? 0 : hour < 6 ? hour : hour + 12];
    else hours = [hour % 12, (hour % 12) + 12];
  }
  const moments = [0, 1, 2].flatMap((days) => hours.map((hour) => at(from, days, hour, minute)));
  const earliest = tomorrow ? at(from, 1, 0, 0) : from + 1;
  return Math.min(...moments.filter((moment) => moment >= earliest));
};

const timeOf = (list, from) => {
  let rest = list;
  if (rest.length > 2 && rest.at(-2) === 'sonra' && ['uyan', 'kalk'].includes(rest.at(-1))) rest = rest.slice(0, -2);
  else if (rest.at(-1) === 'boyunca') rest = rest.slice(0, -1);
  else if (rest.at(-1) === 'kadar') {
    rest = rest.slice(0, -1);
    const until = readUntil(rest, from);
    if (until) return until;
  }
  const duration = readDuration(rest);
  return duration ? from + duration : null;
};

/** "Vega uyan" said about, not to: "… deyince", "… diye bağırdı". What was said ("dediklerimi") is not one of these. */
const QUOTES = /^(?:diy\w*|dey\w*|der|ders\w*|derk\w*|des\w*|dem\w*|den\w*|dedi(?:m|n|k|niz|ler)?|dedig\w*de)$/;
/** What was said during the nap, as the order to wake names it. */
const SAID = /^(?:dedi(?:k|g)\w*|soyledi(?:k|g)\w*|istedi(?:k|g)\w*|anlatti(?:k|g)\w*|yazdi(?:k|g)\w*|not\w*|hepsini)$/;
const DO = new Set(['yap', 'yapsana', 'yapabilirsin', 'yapar', 'hallet', 'halleder', 'uygula', 'baslat', 'basla']);
const DO_NOT = new Set(['yapma', 'yapmadan', 'baslama', 'baslatma', 'uygulama', 'halletme']);

const isName = (word) => NAMES.has(word) || NAME_SUFFIXES.some((suffix) => word.endsWith(suffix) && NAMES.has(word.slice(0, -suffix.length)));

/** The words with the name as `NAME`, whatever its spelling and suffix. */
const NAME = 'vega';
const spoken = (text) => {
  const list = words(text).filter((word) => word !== '-').map((word) => (isName(word) ? NAME : word));
  return list.filter((word, index) => !(NAME_SUFFIXES.includes(word) && list[index - 1] === NAME));
};

/** The sentence without the name and the small words around it; `named` says the name was there. */
const core = (sentence) => {
  const list = spoken(sentence);
  return { named: list.includes(NAME), list: list.filter((word) => word !== NAME && !FILLERS.has(word)) };
};

const isPhrase = ({ named, list }, phrases, misheard) => {
  // "Bir uyu": the small word, not a number; with an hour behind it, it is never right before the order.
  const phrase = (list.length > 1 && list[0] === 'bir' ? list.slice(1) : list).join(' ');
  return phrases.has(phrase) || (named && misheard.has(phrase));
};

/** Sentences as written; the point in "09.00" ends none. */
const sentencesOf = (text) => String(text ?? '').split(/(?<=[.!?…])\s+|\n+/).filter((sentence) => sentence.trim());

/**
 * The order at the start of a sentence, up to one of its commas: `read` says what the first clauses are. The rest must
 * not be about the words themselves.
 */
const beforeComma = (sentence, read) => {
  const clauses = sentence.split(/,\s+/);
  for (let length = clauses.length - 1; length > 0; length -= 1) {
    const rest = clauses.slice(length).join(', ');
    const order = QUOTES.test(spoken(rest)[0] ?? '') ? null : read(clauses.slice(0, length).join(', '));
    if (order) return { order, rest };
  }
  return null;
};

const wholeSleepOrder = (sentence, from) => {
  const said = core(sentence);
  if (isPhrase(said, SLEEP_PHRASES, SLEEP_MISHEARD)) return {};
  const { list, named } = said;
  for (let length = 1; length < list.length && length <= 4; length += 1) {
    const orders = [
      [list.slice(-length), list.slice(0, -length)],
      [list.slice(0, length), list.slice(length)],
    ];
    for (const [order, time] of orders) {
      if (!isPhrase({ named, list: order }, SLEEP_PHRASES, SLEEP_MISHEARD)) continue;
      const until = timeOf(time, from);
      if (until) return { until };
    }
  }
  return null;
};

/** "Tamam.", "Hadi Vega." beside the order say nothing of their own. */
const unlessSmallTalk = (text) => (core(text).list.length > 0 ? text : '');

/**
 * The order to go to sleep, or null: `until` in ms when it names a time, `before` and `after` what else was said around
 * it. A whole sentence has to be the order, or with the name its part before a comma: a sentence that only has the
 * word in it is about something else.
 */
export const sleepOrder = (text, from = Date.now()) => {
  const whole = wholeSleepOrder(text, from);
  if (whole) return whole;
  const sentences = sentencesOf(text);
  for (const [index, sentence] of sentences.entries()) {
    // Among other sentences these two words are as likely a heading.
    const own = sentences.length > 1 && spoken(sentence).join(' ') === 'uyku modu' ? null : wholeSleepOrder(sentence, from);
    const part = own ? { order: own } : beforeComma(sentence, (start) => (core(start).named ? wholeSleepOrder(start, from) : null));
    if (!part) continue;
    const before = unlessSmallTalk(sentences.slice(0, index).join(' '));
    const after = unlessSmallTalk([part.rest, ...sentences.slice(index + 1)].filter(Boolean).join(' '));
    return { ...part.order, ...(before && { before }), ...(after && { after }) };
  }
  return null;
};

const isWholeWakeOrder = (sentence) => {
  const said = core(sentence);
  return said.named && isPhrase(said, WAKE_PHRASES, WAKE_MISHEARD);
};

/** The words behind "Vega uyan" at the start of a sentence without a comma, or null when it is about something else. */
const behindWakeOrder = (sentence) => {
  const list = spoken(sentence);
  const start = list.findIndex((word) => word === NAME || !FILLERS.has(word));
  if (start < 0 || !isWholeWakeOrder(list.slice(start, start + 2).join(' '))) return null;
  const rest = list.slice(start + 2);
  const goesOn = rest[0] === 've' ? rest.length > 1 && !SLEEP_PHRASES.has(rest[1]) : SAID.test(rest[0] ?? '') && !QUOTES.test(rest[0]);
  return goesOn ? rest.join(' ') : null;
};

const givesLeave = (text) => {
  const list = spoken(text);
  return list.some((word) => SAID.test(word)) && list.some((word) => DO.has(word)) && !list.some((word) => DO_NOT.has(word));
};

/**
 * The order to wake up, or null. The name has to be in it, since anybody says "uyan" in a room. `doIt` says the words
 * behind it give leave to do what was said during the nap.
 */
export const wakeOrder = (text) => {
  if (isWholeWakeOrder(text)) return { doIt: false };
  const sentences = sentencesOf(text);
  for (const [index, sentence] of sentences.entries()) {
    let rest = null;
    if (isWholeWakeOrder(sentence) || /(?:^| )vega uyan$/.test(spoken(sentence).join(' '))) rest = '';
    else rest = beforeComma(sentence, (start) => isWholeWakeOrder(start))?.rest ?? behindWakeOrder(sentence);
    if (rest !== null) return { doIt: givesLeave([rest, ...sentences.slice(index + 1)].join(' ')) };
  }
  return null;
};

const SLEEP_TAG = /<uyu\s*(?:\/>|>([^<]*)(?:<\/uyu>)?)/;

/** The order a model gives with `<uyu/>` or `<uyu>yarım saat</uyu>`, or null: `until` when it names a time that is understood. */
export const sleepTag = (reply, from = Date.now()) => {
  const tag = String(reply ?? '').match(SLEEP_TAG);
  if (!tag) return null;
  const { until } = sleepOrder(`${tag[1] ?? ''} uyu`, from) ?? {};
  return until ? { until } : {};
};

const PROMISES = new Set([
  'susuyorum', 'uyuyorum', 'uykuya geciyorum', 'uykuya daliyorum', 'uyku moduna geciyorum', 'uyku moduna giriyorum', 'uyku modundayim', 'sessize geciyorum', 'sessiz kaliyorum',
  'susayim', 'uyuyayim', 'uyurum', 'susarim',
]);
const AGREES = new Set(['tamam', 'tamamdir', 'peki', 'olur', 'anlastik', 'tabii', 'elbette', 'ben']);

/** Vega says of itself that it goes to sleep: the sentence is that, at most behind a word of agreement. */
const isPromise = (sentence) => {
  const own = sentence.split(/,\s+/).map((clause) => words(clause)).filter((list) => !(AGREES.has(list[0]) && list.length <= 2));
  const said = (own[0] ?? []).filter((word) => !AGREES.has(word) && !FILLERS.has(word)).join(' ');
  return PROMISES.has(said);
};

/** A reply of Vega without the tag and without the sentences that say it goes to sleep; `order` is set when it had either, since what it says has to be true. */
export const takeSleep = (reply, from = Date.now()) => {
  const tagged = sleepTag(reply, from);
  const text = String(reply ?? '').replace(SLEEP_TAG, ' ');
  const sentences = sentencesOf(text);
  const others = sentences.filter((sentence) => !isPromise(sentence));
  if (!tagged && others.length === sentences.length) return { order: null, text: String(reply ?? '') };
  return { order: tagged ?? {}, text: others.length === sentences.length ? text.trim() : others.join(' ').trim() };
};

/** For the models: only the tag puts Vega to sleep, words alone would leave it listening. */
export const SLEEP_RULE =
  'Kullanıcı sana uyumanı, susup beklemeni ya da uyku moduna geçmeni söylediyse cevabın yalnız <uyu/> olsun; süre ya da saat verdiyse <uyu>yarım saat</uyu> gibi yaz. "Susuyorum", "uyuyorum" deme, uykuyu etiket başlatır ve onu söyler. Başkasının uyuması, kullanıcının kendi uykusu ya da uyku modunu sorması bunu gerektirmez.';

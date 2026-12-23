import { words } from './turkish-words.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How speech recognition writes the name when it mishears it. */
const NAMES = new Set(['vega', 'vegaa', 'vegas', 'veka', 'weka', 'wega', 'vego', 'vegan', 'bega', 'beka', 'vegam', 'vegacim', 'mega']);
const FILLERS = new Set(['hey', 'hadi', 'haydi', 'tamam', 'peki', 'ok', 'okay', 'lutfen', 'artik', 'simdi', 'sen', 'biraz', 'bakalim', 'canim', 'ya', 'hemen', 've']);

const SLEEP_PHRASES = new Set([
  'uyu', 'uyuu', 'uyuuu', 'u yu', 'uyuy', 'git uyu', 'uyu uyu', 'uyusana', 'uyuyabilirsin', 'uyuya bilirsin', 'uyuyabilir misin', 'uyumaya basla', 'uyumaya gec', 'uyku modu',
  'uyku moduna gec', 'uyku moduna gir', 'uyku modunu ac', 'uyku moduna gecebilirsin', 'uykuya gec', 'uykuya dal', 'uykuya gir', 'uykuya yat',
]);
const WAKE_PHRASES = new Set(['uyan', 'uyann', 'u yan', 'uyan uyan', 'uyansana', 'uyanabilirsin', 'uyan bilirsin', 'uyanir misin', 'uyanabilir misin', 'uykudan uyan', 'uyku modundan cik', 'uyku modunu kapat']);
/** Real words of their own that the order is misheard as; they count only together with the name. */
const SLEEP_MISHEARD = new Set(['oyu', 'uyo', 'uy', 'uyur', 'uyum', 'huyu', 'suyu']);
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

/** The sentence without the name and the small words around it; `named` says the name was there. */
const core = (sentence) => {
  const list = words(sentence).filter((word) => word !== '-');
  const named = list.some((word) => NAMES.has(word));
  return { named, list: list.filter((word) => !NAMES.has(word) && !FILLERS.has(word)) };
};

const isPhrase = ({ named, list }, phrases, misheard) => {
  const phrase = list.join(' ');
  return phrases.has(phrase) || (named && misheard.has(phrase));
};

/**
 * The order to go to sleep, `{ until }` in ms when it names a time, or null. The whole sentence has to be the order:
 * a sentence that only has the word in it is about something else.
 */
export const sleepOrder = (sentence, from = Date.now()) => {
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

/** The order to wake up; like the order to sleep, only as a whole sentence. */
export const isWakeOrder = (sentence) => isPhrase(core(sentence), WAKE_PHRASES, WAKE_MISHEARD);

import { OPENCHAMBER_READ_TOOL_NAMES, OPENCHAMBER_WRITE_TOOL_NAMES } from './openchamber-tools.js';
import { READ_TOOL_NAMES } from './read-tools.js';
import { words } from './turkish-words.js';

export { words };

/** Tools whose call means the turn's answer comes from the user's real systems. */
export const GROUNDED_TOOLS = new Set([
  'delegate',
  'explain_file',
  'status',
  'show',
  'show_media',
  'answer_pending',
  'approve_pending',
  ...READ_TOOL_NAMES,
  ...OPENCHAMBER_READ_TOOL_NAMES,
  ...OPENCHAMBER_WRITE_TOOL_NAMES,
]);

// The user's own machine named by its kind rather than by a configured label; matched before folding so "maç" stays apart.
const DEVICE_WORDS = new Set(['mac', 'macbook']);
// A name written together with its case suffix: "pixelde", "zoneun", "gateteki".
const NAME_SUFFIX = /^(?:y?[aeiu]|n?[iu]n|[dt][ae]n?|[dt][ae]ki|y?l[ae]|s[iu])?$/;
const SPOKEN_DIGITS = ['sifir', 'bir', 'iki', 'uc', 'dort', 'bes', 'alti', 'yedi', 'sekiz', 'dokuz'];
// Letter names as speech recognition writes a spelled-out name: "em es ay" is MSI.
const LETTER_NAMES = {
  be: 'b',
  ce: 'c',
  de: 'd',
  fe: 'f',
  ge: 'g',
  he: 'h',
  je: 'j',
  ke: 'k',
  le: 'l',
  el: 'l',
  me: 'm',
  em: 'm',
  ne: 'n',
  en: 'n',
  pe: 'p',
  pi: 'p',
  re: 'r',
  ar: 'r',
  se: 's',
  es: 's',
  te: 't',
  ti: 't',
  ve: 'v',
  vi: 'v',
  ye: 'y',
  ze: 'z',
  ay: 'i',
  ey: 'a',
};
const MIN_SKELETON = 5;

const STRONG = [
  /^log(?!ar|ic|o)/,
  /^sunucu/,
  /^server/,
  /^servis/,
  /^service/,
  /^commit/,
  /^deploy/,
  /^push/,
  /^merge/,
  /^branch/,
  /^repo(?!rt)/,
  /^oturum/,
  /^session/,
  /^worktree/,
  /^docker/,
  /^konteyner/,
  /^container/,
  /^build/,
  /^derle/,
  /^migration/,
  /^veritaban/,
  /^database/,
  /^disk/,
  /^cpu/,
  /^gpu/,
  /^ram$/,
  /^ssh$/,
  /^cron/,
  /^nginx/,
  /^systemd/,
  /^mqtt/,
  /^port(?!akal|re|ugal)/,
  /^yedek/,
  /^backup/,
  /^komut/,
  /^pr$/,
  /^issue/,
  /^todo/,
  /^offline/,
  /^online/,
  /^restart/,
  /^crash/,
  /^uptime/,
  /^pipeline/,
];

const WEAK = [
  /^durum/,
  /^status/,
  /^test/,
  /^dosya/,
  /^files?$/,
  /^proje/,
  /^projects?$/,
  /^hata/,
  /^errors?$/,
  /^is$/,
  /^isi$/,
  /^isler/,
  /^islem/,
  /^gorev/,
  /^jobs?$/,
  /^tasks?$/,
  /^calis/,
  /^running$/,
  /^bitti/,
  /^bitir/,
  /^kurul/,
  /^yuklen/,
  /^guncel/,
  /^ayakta/,
  /^cokt/,
  /^takil/,
  /^alemde$/,
  /^orada$/,
  /^orda$/,
  /^bot/,
  /^bildirim/,
  /^uyari/,
  /^alerts?$/,
  /^notifications?$/,
  /^not(?:lar|um|im)/,
  /^hallet/,
  /^coz/,
  /^bak(?:sana|ar|abilir|ip|tin|tiniz|$)/,
  /^kontrol/,
  /^check/,
  /^listele/,
  /^mesele/,
  /^mevzu/,
  /^yapilacak/,
  /^okunmami/,
  /^unread$/,
  /^elimde/,
  /^ustumde/,
  /^uzerimde/,
  /^notes?$/,
  /^ozetle/,
  /^arkada$/,
  /^klasor/,
  /^folders?$/,
]

// When it happened: a question about this morning or last night is about the user's own day.
const RECENT_WORDS = new Set(['demin', 'dun', 'dunku', 'sabah', 'sabahki', 'gece', 'geceki', 'son', 'yesterday', 'overnight', 'tonight', 'latest']);
const RECENT_PHRASES = [' az once', ' bu sabah', ' this morning', ' last night', ' en son', ' yuzde kac', ' arka plan'];

// First person plural past and its participles, and "yapmışım": "yaptık", "hallettik", "kaldığımız".
const PERSONAL_PAST = /(?:[dt][iu]k|[dt][iu]g(?:imiz|umuz)|mistik|misim|musum)$/;
// "aldığım", "kaydetmiştim": the user's own past, but as often just a way of speaking ("aradığım cevap").
const OWN_PAST = /(?:[dt][iu]g(?:im|um)|m[iu]st[iu]m)$/;
const PERSONAL_PAST_PHRASES = [' did we ', ' were we ', ' we were ', ' we did ', ' have we ', ' did i '];
// Loanwords that end like a first person plural past.
const NOT_PERSONAL_PAST = new Set([
  'pratik',
  'teknik',
  'politik',
  'mantik',
  'elektrik',
  'kritik',
  'klasik',
  'optik',
  'plastik',
  'statik',
  'romantik',
  'estetik',
  'otantik',
  'gotik',
  'akustik',
  'lojistik',
  'istatistik',
  'dramatik',
  'otomatik',
  'sistematik',
  'matematik',
  'durduk',
  'artik',
]);
const PAST_VERB = /(?:[dt][iu]|mis|mus)$/;
// "ne konuştuk", "ne demiştin", "ne sormuştum": about this conversation with Vega, which she has in her context. Only as the
// object of "ne": "konuştuğumuz deploy bitti mi" asks about the work, not the talk.
const CONVERSATION_RECALL = /^(?:konus(?:tu|mus|tug|uyordu)|sohbet|dedi[mnk]|dedig|demis|soyledi|soylemis|sordu[mnk]|sordug|sormus)/;
const SECOND_PERSON_PAST = /[dt][iu]n$/;
const NOT_VERBS = new Set(['simdi', 'kedi', 'adi', 'idi', 'mi', 'mu', 'bugun', 'dun']);
const PROGRESSIVE = /(?:iyo|uyo)r?$/;
const QUESTION = new Set(['mi', 'mu']);
const FIRST_PERSON_QUESTION = new Set(['miyim', 'muyum', 'miyiz', 'muyuz', 'miydim', 'muydum']);
const SELF_WORDS = new Set(['sen', 'senin', 'sana', 'seni', 'kendin', 'nasilsin', 'misin', 'musun', 'you', 'your', 'yourself']);
const OWNER_WORDS = new Set(['benim', 'bizim', 'bizde', 'bende', 'my', 'our', 'mine']);
const STATE_WORDS = new Set(['ayakta', 'alemde', 'durumda', 'running', 'online', 'down', 'up']);
const WHY_WORDS = new Set(['niye', 'neden', 'why']);
const EN_STATE = new Set([
  'done',
  'finished',
  'finish',
  'complete',
  'completed',
  'running',
  'online',
  'down',
  'up',
  'crashed',
  'failing',
  'failed',
  'passed',
  'deployed',
  'pushed',
  'merged',
  'broken',
  'working',
]);
const EN_YES_NO = new Set(['is', 'are', 'did', 'has', 'have', 'was', 'were']);

// Questions about knowledge in general: definitions, comparisons, how-to, advice, recipes.
const GENERAL_WORDS = new Set(['nedir', 'nelerdir', 'neler', 'farki', 'fark', 'farklar', 'farklari', 'sence', 'onerirsin', 'onerir', 'tavsiye', 'mantikli', 'olsan', 'tarif', 'tarifi', 'genelde', 'difference', 'definition', 'recipe', 'explain']);
const GENERAL_PHRASES = [
  ' ne demek',
  ' ne anlama',
  ' ise yar',
  ' genel olarak',
  ' en iyi ',
  ' neden onemli',
  ' what does',
  ' what is a ',
  ' what is an ',
  ' how do i ',
  ' how do you ',
  ' how does',
  ' how to ',
  ' why does ',
  ' why do ',
  ' best way',
  ' in general',
  ' how should ',
  ' how can i ',
  ' hangi arac',
  ' daha iyi',
  ' would you ',
  ' should i ',
  ' ne olur ',
  ' hangi komut',
];
// Saying goodbye ends the turn whatever else it mentions ("yarın kaldığımız yerden devam ederiz").
const FAREWELL_PHRASES = [' iyi geceler', ' gorusuruz', ' hosca kal', ' good night', ' see you'];
// "sıralanır", "tercih edilir", "kullanılıyor": the general passive; "seçilmeli": advice; "seçerdin": what would you do.
const GENERAL_PASSIVE = /(?:il|ul|in|un|an|en)(?:ir|ur)$/;
const GENERAL_PASSIVE_PROGRESSIVE = /(?<!b)(?:il|ul|in|un)(?:iyor|iyo|uyor|uyo)$/;
const WOULD_YOU = /(?:ir|ur|ar|er)d[iu]n$/;
const ADVICE = /m[ae]li(?:dir|yim|yiz)?$/;
const AORIST = /(?:ir|ur|ar|er)$/;
// "önlemek için hangi başlıklar": what it takes to do something, asked in general.
const INFINITIVE = /m[ae]k$/;
const ASKING_WORDS = new Set(['hangi', 'nasil', 'ne', 'neler', 'which', 'what']);
// "görürüz", "yaparız": what one does in general.
const GENERAL_WE = /[aeiu]r[iu]z$/;

const anyMatch = (patterns, word) => patterns.some((pattern) => pattern.test(word));

const nameParts = (names) =>
  [...new Set(names.flatMap((name) => words(name).flatMap((word) => [word, ...word.split(/[-_]/)])))].filter((part) => part.length >= 3);

// "MacBook-Air" names a machine only as a whole; its pieces ("air", "pro") are ordinary words.
const hostNameParts = (labels) => [...new Set(labels.flatMap((label) => words(label)))].filter((part) => part.length >= 3);

const namesWord = (parts, word) => parts.some((part) => word.startsWith(part) && NAME_SUFFIX.test(word.slice(part.length)));

// Consonants only, so a misheard "open çembr" still meets "openchamber".
const skeleton = (word) => word.replace(/[aeiouh0-9-]/g, '');

const spelledInitials = (list) => {
  const found = [];
  let run = '';
  for (const word of [...list, '']) {
    if (LETTER_NAMES[word]) {
      run += LETTER_NAMES[word];
      continue;
    }
    // The last letter can carry the case suffix: "em es aydaki".
    if (run && LETTER_NAMES[word.slice(0, 2)] && word.length > 2 && NAME_SUFFIX.test(word.slice(2))) run += LETTER_NAMES[word.slice(0, 2)];
    if (run.length >= 2) found.push(run);
    run = '';
  }
  return found;
};

/** A name split, spelled or misheard by speech recognition: "moda erp", "em es ay", "open çembr". */
const namesHeard = (parts, list) => {
  const joinedPairs = list.slice(1).flatMap((word, index) => [`${list[index]}${word}`, `${list[index]}${word}${list[index + 2] ?? ''}`]);
  const candidates = [...joinedPairs, ...spelledInitials(list)];
  const longParts = parts.filter((part) => skeleton(part).length >= MIN_SKELETON);
  return candidates.some(
    (candidate) => namesWord(parts, candidate) || longParts.some((part) => skeleton(candidate).startsWith(skeleton(part)) && skeleton(candidate).length - skeleton(part).length <= 2),
  );
};

// "Pi5" heard as "pi beş": the label's digit is spoken as a word.
const spokenLabel = (parts, list) =>
  parts.some((part) => {
    const match = /^([a-z]+)(\d)$/.exec(part);
    if (!match) return false;
    const digit = SPOKEN_DIGITS[Number(match[2])];
    return list.some((word, index) => word === match[1] && list[index + 1]?.startsWith(digit));
  });

const nextIsQuestion = (list, index) => QUESTION.has(list[index + 1]);

// "Pi5'te", "MSI'daki": a machine named as the place something happens, not as a topic.
const LOCATIVE = /^(?:[dt][ae]|[dt][ae]ki|y?[ae])$/;
const hostLocated = (parts, list) =>
  list.some((word, index) => parts.some((part) => (word === part && LOCATIVE.test(list[index + 1] ?? '')) || (word.startsWith(part) && LOCATIVE.test(word.slice(part.length)))));

const isGeneralKnowledge = (list, joined) =>
  list.some(
    (word, index) =>
      GENERAL_WORDS.has(word) ||
      (word.length >= 6 && GENERAL_PASSIVE.test(word) && !nextIsQuestion(list, index)) ||
      (word.length >= 8 && GENERAL_PASSIVE_PROGRESSIVE.test(word) && !nextIsQuestion(list, index)) ||
      (word.length >= 6 && WOULD_YOU.test(word)) ||
      (word.length >= 6 && ADVICE.test(word)) ||
      (word.length >= 6 && GENERAL_WE.test(word) && !nextIsQuestion(list, index)),
  ) ||
  GENERAL_PHRASES.some((phrase) => joined.includes(phrase)) ||
  list.some((word, index) => {
    const next = list[index + 1] ?? '';
    return word === 'nasil' && next.length > 3 && (AORIST.test(next) || PROGRESSIVE.test(next)) && !nextIsQuestion(list, index + 1);
  }) ||
  (list.some((word) => WHY_WORDS.has(word)) && AORIST.test(list.at(-1)) && list.at(-1).length >= 3) ||
  (list.some((word, index) => word.length > 4 && INFINITIVE.test(word) && list[index + 1] === 'icin') && list.some((word) => ASKING_WORDS.has(word)));

const pastQuestion = (list) =>
  list.some((word, index) => {
    if (!QUESTION.has(word)) return false;
    return [list[index - 1], list[index + 1]].some((near) => near && !NOT_VERBS.has(near) && PAST_VERB.test(near));
  }) ||
  (list[0] === 'ne' && PAST_VERB.test(list[1] ?? ''));

/**
 * How surely a user's turn asks about their own machines, projects, sessions, files or past work, the questions
 * Gemini must not answer from its own knowledge: `strong` when it names one of them or the user's past work,
 * `weak` when only softer signals add up, `null` otherwise. `context` names what this user has: host labels,
 * project names and the titles of followed jobs.
 */
export function systemQuestionLevel(text, { hostLabels = [], projectNames = [], jobTitles = [] } = {}) {
  const list = words(text);
  if (list.length === 0) return null;
  const joined = ` ${list.join(' ')} `;
  const hostParts = hostNameParts(hostLabels);
  const projectParts = nameParts(projectNames);
  const titleParts = new Set(nameParts(jobTitles).filter((part) => part.length >= 4));

  const hostNamed = list.some((word) => namesWord(hostParts, word)) || spokenLabel(hostParts, list) || namesHeard(hostParts, list);
  const deviceNamed = String(text)
    .toLocaleLowerCase('tr')
    .split(/[^a-zçğıöşü0-9]+/)
    .some((word) => DEVICE_WORDS.has(word));
  const projectNamed = list.some((word) => namesWord(projectParts, word)) || namesHeard(projectParts, list);
  const titleNamed = list.filter((word) => titleParts.has(word)).length >= 2;
  const recent = list.some((word) => RECENT_WORDS.has(word)) || RECENT_PHRASES.some((phrase) => joined.includes(phrase));
  const pastWork =
    list.some((word) => word.length > 4 && !NOT_PERSONAL_PAST.has(word) && PERSONAL_PAST.test(word)) ||
    PERSONAL_PAST_PHRASES.some((phrase) => joined.includes(phrase));
  if (FAREWELL_PHRASES.some((phrase) => joined.includes(phrase))) return null;
  const recallQuestion = list.some((word, index) => (word === 'ne' || word === 'neler') && CONVERSATION_RECALL.test(list[index + 1] ?? ''));
  if (recallQuestion && !hostNamed && !deviceNamed && !projectNamed && !titleNamed && !list.some((word) => anyMatch(STRONG, word))) return null;
  if (isGeneralKnowledge(list, joined) && !pastWork && !hostLocated(hostParts, list)) return null;

  const named = hostNamed || deviceNamed || projectNamed || titleNamed || pastWork;
  if (named) return 'strong';
  const aboutVega = list.some((word) => SELF_WORDS.has(word));
  const strongWord = list.some((word) => anyMatch(STRONG, word));
  const enStateQuestion = EN_YES_NO.has(list[0]) && list.some((word) => EN_STATE.has(word));
  const progressiveQuestion = list.some((word, index) => QUESTION.has(word) && PROGRESSIVE.test(list[index - 1] ?? ''));
  const stateQuestion = enStateQuestion || pastQuestion(list) || progressiveQuestion || list.some((word) => STATE_WORDS.has(word));
  const owned = recent || stateQuestion || list.some((word) => OWNER_WORDS.has(word));
  // A system word says what the question is about, not that it is about this user's system ("nginx'te proxy
  // pass ne değiştirir"); asked of Vega herself ("offline çalışabiliyor musun") it says even less.
  if (strongWord) return owned && !aboutVega ? 'strong' : 'weak';
  if (!aboutVega && (enStateQuestion || pastQuestion(list))) return 'strong';

  const signals = [
    list.filter((word) => anyMatch(WEAK, word)).length,
    recent,
    progressiveQuestion,
    list.includes('neydi'),
    list.some((word, index) => QUESTION.has(word) && SECOND_PERSON_PAST.test(list[index - 1] ?? '')),
    list.some((word) => FIRST_PERSON_QUESTION.has(word)),
    list.some((word) => WHY_WORDS.has(word)) && list.some((word) => !NOT_VERBS.has(word) && (PAST_VERB.test(word) || word === 'didnt')),
    joined.includes(' ne oldu '),
    joined.includes(' for me '),
    list.filter((word) => word.length > 5 && OWN_PAST.test(word)).length,
  ];
  return signals.reduce((sum, signal) => sum + Number(signal), 0) >= 2 ? 'weak' : null;
}

const CORRECTION_PREFIX = '[SİSTEM]';

/** The text that sends Gemini back to the tools after it began answering a system question from its own knowledge. */
export const correctionText = (question) =>
  `${CORRECTION_PREFIX} Bu soru kullanıcının kendi sistemleriyle ilgili; kendi bilginle cevap verme, az önce söylediğini tekrar etme. Yalnız okuma istiyorsa (klasörde ne var, dosyada ne yazıyor, bir metin nerede geçiyor, git ya da servis durumu) hemen okuma araçlarını çağır, log ya da hata yorumu istiyorsa explain_file; değilse hemen delegate aracını çağır (iş durumu soruluyorsa status). Başlama cümlesini sistem söyler. Kullanıcının sorusu: "${String(question).replaceAll('"', "'")}"`;

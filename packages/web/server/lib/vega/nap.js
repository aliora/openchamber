import fs from 'node:fs';
import path from 'node:path';

// A timer stands still while the machine itself sleeps, so the clock is looked at again and again.
const LOOK_AGAIN_MS = 60 * 1000;
const MAX_HELD_LINES = 50;
const MAX_NAMED = 3;
const MAX_TITLE_WORDS = 6;

const isTime = (value) => Number.isFinite(value) && value > 0;

const read = (file, logger) => {
  if (!file) return null;
  try {
    const { since, until, held, underWay, cutOff, told } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isTime(since)) return null;
    return {
      since,
      until: isTime(until) ? until : null,
      held: Array.isArray(held) ? held.filter((line) => line?.text) : [],
      underWay: Array.isArray(underWay) ? underWay : [],
      cutOff: Array.isArray(cutOff) ? cutOff : [],
      told: Array.isArray(told) ? told : [],
    };
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn('[vega] saved nap was not read:', error.message);
    return null;
  }
};

/**
 * The nap: Vega stays in the call, its work goes on and it still speaks, but it does not listen until it is woken.
 * Holds the lines nobody could hear and the work already told, and survives a restart; `onTimeUp` runs when a timed nap is over.
 */
export function createNap({ file, now = Date.now, timers = globalThis, logger = console, onTimeUp }) {
  let nap = read(file, logger);
  let timer = null;

  const save = () => {
    if (!file) return;
    try {
      if (!nap) {
        fs.rmSync(file, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(nap), { mode: 0o600 });
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      logger.warn('[vega] nap was not saved:', error.message);
    }
  };

  const watchClock = () => {
    timers.clearTimeout(timer);
    if (!nap?.until) return;
    timer = timers.setTimeout(() => {
      if (nap?.until && now() >= nap.until) onTimeUp();
      else watchClock();
    }, Math.min(Math.max(0, nap.until - now()), LOOK_AGAIN_MS));
  };

  return {
    /** What clients are told, or null while Vega is awake. */
    current: () => nap && (nap.until ? { since: nap.since, until: nap.until } : { since: nap.since }),
    /** `underWay` are the work cards that go on now. */
    start(until, underWay = []) {
      nap = { since: now(), until: until ?? null, held: [], underWay, cutOff: [], told: [] };
      save();
      watchClock();
    },
    /** Ends the nap and hands over what was kept; null when there was none. */
    end() {
      const ended = nap;
      nap = null;
      timers.clearTimeout(timer);
      if (ended) save();
      return ended;
    },
    hold(line) {
      nap.held.push(line);
      if (nap.held.length > MAX_HELD_LINES) nap.held.shift();
      save();
    },
    /** The outcome of these work cards was said aloud. */
    tell(cardIds) {
      if (cardIds.length === 0) return;
      nap.told = [...new Set([...nap.told, ...cardIds])];
      save();
    },
    /** Other work cards go on now. Kept on disk, because only this server knows them. */
    follow(underWay) {
      if (!nap || (underWay.length === nap.underWay.length && underWay.every((id) => nap.underWay.includes(id)))) return;
      nap.underWay = underWay;
      save();
    },
    /** Whether the line that tells of this work card is among those held. */
    keeps: (cardId) => nap.held.some(({ tells }) => tells?.includes(cardId)),
    forget() {
      if (!nap) return;
      nap.held = [];
      nap.underWay = [];
      nap.cutOff = [];
      nap.told = [];
      save();
    },
    /** After a restart: goes on with a saved nap. What was under way is what the restart cut off. */
    resume() {
      if (!nap) return;
      nap.cutOff = [...new Set([...nap.cutOff, ...nap.underWay])];
      nap.underWay = [];
      save();
      watchClock();
    },
    dispose: () => timers.clearTimeout(timer),
  };
}

export const NOTHING_NEW_LINE = 'Buradayım, yeni bir şey yok.';

const STILL_SPEAKS = 'Seni dinlemiyorum ama gerekirse konuşurum.';

export const napLine = (until) => {
  if (!until) return `Tamam, uyuyorum. ${STILL_SPEAKS}`;
  const time = new Date(until);
  return `Tamam, uyuyorum, uyanma saatim ${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}. ${STILL_SPEAKS}`;
};

/** A title inside a sentence: its first clause, short, and without marks that would end the sentence. */
const spokenTitle = (title) => title.split(/,\s/)[0].replace(/[.!?…:;"“”]+/g, ' ').trim().split(/\s+/).slice(0, MAX_TITLE_WORDS).join(' ');

const about = (titles, verb) => {
  const names = titles.map(spokenTitle).filter(Boolean);
  if (titles.length === 0) return [];
  if (titles.length > MAX_NAMED || names.length < titles.length) return [`${titles.length} iş ${verb}`];
  if (names.length === 1) return [`${names[0]} işi ${verb}`];
  return [`${names.slice(0, -1).join(', ')} ve ${names.at(-1)} işleri ${verb}`];
};

const sentence = (parts) => {
  const text = parts.join(', ');
  return text ? `${text[0].toLocaleUpperCase('tr')}${text.slice(1)}.` : '';
};

/**
 * What Vega says on waking, at most two sentences: what waits for the user, then what failed, then what is done.
 * Written by rule from what was recorded: `cards` are the work cards not told yet, `news` the user's own sessions
 * (`{ kind, name }` of the session watch), `held` the lines kept back.
 */
export const wakeSummary = ({ since, held, cutOff }, { cards, news: gathered, approvalOpen = false, questionOpen = false }) => {
  // What still waits is gathered anew on waking.
  const news = [...held.flatMap((line) => line.news ?? []).filter(({ kind }) => kind === 'finished' || kind === 'failed'), ...gathered];
  const ended = (status) => cards.filter((card) => card.status === status && card.endedAt >= since).map((card) => card.title);
  const sessions = (...kinds) => news.filter(({ kind }) => kinds.includes(kind)).map(({ name }) => name);
  const asked = questionOpen || held.some(({ source, text }) => source === 'brain' && text.trim().endsWith('?'));
  const waiting = [...cards.filter((card) => card.status === 'waiting').map((card) => card.title), ...news.filter(({ kind }) => kind !== 'finished' && kind !== 'failed').map(({ name }) => name)];
  const halted = cards.filter((card) => card.status === 'stopped' && (card.endedAt >= since || cutOff.includes(card.id))).map((card) => card.title);
  const first = sentence([
    ...(asked ? ['sana bir sorum var'] : []),
    ...(approvalOpen ? ['bir işlem onayını bekliyor'] : []),
    ...about(waiting, 'seni bekliyor'),
    ...about([...ended('error'), ...sessions('failed')], 'hata verdi'),
    ...about(halted, 'yarıda kaldı'),
  ]);
  const second = sentence(about([...ended('done'), ...sessions('finished')], 'bitti'));
  return [first, second].filter(Boolean).join(' ') || NOTHING_NEW_LINE;
};

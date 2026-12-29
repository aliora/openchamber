import { readJsonRecord, timesOf, writeJsonRecord } from './json-file.js';
import { reviewPhoneNotice, stuckPhoneNotice } from './phone-notices.js';

const LOOK_MS = 30 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_TOLD = 2000;
// A machine that comes and goes takes its entry along; only a longer absence makes the same trouble news again.
const STUCK_GONE_MS = 60 * 60 * 1000;

const keyOf = ({ story, sha, turn }) => `${story}:${sha}:${turn}`;
const stuckKeyOf = ({ story, text }) => `${story}:${text}`;

/**
 * Tells the phone once about every video that waits for the owner. A video is one story, sha and turn. What was told
 * is on disk before the notice leaves, and has no expiry: a video may wait for weeks. Only a notice that no phone
 * got is tried again.
 *
 * Stuck work is told once too, for as long as it stays on the board.
 */
export function createReviewNotices({ file, readBoard, push, now = Date.now, timers = globalThis, logger = console }) {
  const saved = readJsonRecord(file, 'review notices', logger);
  const told = timesOf(saved.told);
  /** Stuck work the phone knows, with when it left the board; 0 while it is there. */
  const stuckTold = timesOf(saved.stuck);
  let timer = null;
  let run = null;
  let quietUntil = 0;
  let lastProblem = '';

  const save = () => {
    for (const oldest of [...told.keys()].slice(0, -MAX_TOLD)) told.delete(oldest);
    writeJsonRecord(file, { told: Object.fromEntries(told), stuck: Object.fromEntries(stuckTold) });
  };

  /** `keys` are what `notice` tells, noted in `record` as `mark`. */
  const tell = async (notice, record, keys, mark) => {
    for (const key of keys) record.set(key, mark);
    save();
    let accepted = 0;
    try {
      ({ accepted } = await push(notice));
    } catch (error) {
      logger.warn('[vega] review notice could not be sent:', error.message);
    }
    if (accepted > 0) return;
    for (const key of keys) record.delete(key);
    save();
    quietUntil = now() + RETRY_MS;
  };

  /** Notes which known stuck work left the board or is back on it. */
  const followStuck = (stuck) => {
    const present = new Set(stuck.map(stuckKeyOf));
    let changed = false;
    for (const [key, goneAt] of [...stuckTold]) {
      const isBack = present.has(key) && goneAt > 0 && now() - goneAt < STUCK_GONE_MS;
      if (isBack) stuckTold.set(key, 0);
      else if (goneAt > 0 && now() - goneAt >= STUCK_GONE_MS) stuckTold.delete(key);
      else if (!present.has(key) && goneAt === 0) stuckTold.set(key, now());
      else continue;
      changed = true;
    }
    if (changed) save();
  };

  const look = async (mine) => {
    try {
      const { waiting, stuck } = await readBoard();
      lastProblem = '';
      for (const card of waiting) {
        if (run === mine && card.sha && now() >= quietUntil && !told.has(keyOf(card))) await tell(reviewPhoneNotice(card), told, [keyOf(card)], now());
      }
      if (run !== mine) return;
      followStuck(stuck);
      const news = stuck.filter((entry) => !stuckTold.has(stuckKeyOf(entry)));
      if (news.length > 0 && now() >= quietUntil) await tell(stuckPhoneNotice(news), stuckTold, news.map(stuckKeyOf), 0);
    } catch (error) {
      // A server without the key file has no reviews, which is nothing to report.
      if (error.code !== 'off' && error.message !== lastProblem) logger.warn('[vega] video reviews:', error.message);
      lastProblem = error.message;
    }
  };

  // A restart can come while a look is still out; `mine` keeps the old round from going on next to the new one.
  const loop = async (mine) => {
    await look(mine);
    if (run === mine) timer = timers.setTimeout(loop, LOOK_MS, mine);
  };

  return {
    start() {
      if (run) return;
      run = {};
      timer = timers.setTimeout(loop, 0, run);
    },
    /** The owner just decided about this video. When it waits again or still, that is no news. */
    known({ waiting }, story) {
      const card = waiting.find((entry) => entry.story === story);
      if (!card) return;
      told.set(keyOf(card), now());
      save();
    },
    stop() {
      run = null;
      timers.clearTimeout(timer);
    },
  };
}

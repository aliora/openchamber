import { readJsonRecord, timesOf, writeJsonRecord } from './json-file.js';
import { reviewPhoneNotice } from './phone-notices.js';

const LOOK_MS = 30 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_TOLD = 2000;

const keyOf = ({ story, sha, turn }) => `${story}:${sha}:${turn}`;

/**
 * Tells the phone once about every video that waits for the owner. A video is one story, sha and turn. What was told
 * is on disk before the notice leaves, and has no expiry: a video may wait for weeks. Only a notice that no phone
 * got is tried again.
 */
export function createReviewNotices({ file, readBoard, push, now = Date.now, timers = globalThis, logger = console }) {
  const told = timesOf(readJsonRecord(file, 'review notices', logger).told);
  let timer = null;
  let run = null;
  let quietUntil = 0;
  let lastProblem = '';

  const save = () => {
    for (const oldest of [...told.keys()].slice(0, -MAX_TOLD)) told.delete(oldest);
    writeJsonRecord(file, { told: Object.fromEntries(told) });
  };

  const tell = async (card) => {
    const key = keyOf(card);
    told.set(key, now());
    save();
    let accepted = 0;
    try {
      ({ accepted } = await push(reviewPhoneNotice(card)));
    } catch (error) {
      logger.warn('[vega] review notice could not be sent:', error.message);
    }
    if (accepted > 0) return;
    told.delete(key);
    save();
    quietUntil = now() + RETRY_MS;
  };

  const look = async (mine) => {
    try {
      const { waiting } = await readBoard();
      lastProblem = '';
      for (const card of waiting) {
        if (run === mine && card.sha && now() >= quietUntil && !told.has(keyOf(card))) await tell(card);
      }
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

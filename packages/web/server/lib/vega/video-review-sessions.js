import fs from 'node:fs/promises';

import { z } from 'zod';

import { createMessageId } from '../dispatch-results/runtime.js';
import { readJsonRecord, writeJsonRecord } from './json-file.js';
import { ReviewError } from './video-review.js';

const RETRY_MS = 60 * 1000;
// The decision itself stands in the review service, so old news is let go.
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const GROUPS = ['waiting', 'approved', 'fix', 'trash'];
const GROUP_OF = { approve: 'approved', fix: 'fix', trash: 'trash', undo: 'waiting' };

const bindingSchema = z.object({ hostId: z.string().min(1), sessionId: z.string().min(1), title: z.string().optional() });
const messageSchema = z.object({
  id: z.string(),
  hostId: z.string(),
  sessionId: z.string(),
  text: z.string(),
  device: z.record(z.string(), z.string()),
  at: z.number(),
});

const said = ({ story, decision, note, question }) => {
  const words = {
    approve: `${question === 'publish' ? 'Yayınla' : 'Onayla'} (${story}).`,
    fix: `Düzelt (${story}): ${String(note ?? '').trim()}`,
    trash: `Çöpe at (${story}).`,
    undo: `Karar geri alındı (${story}): video yeniden onay bekliyor.`,
  };
  return `${words[decision]}\n\nKarar onay servisinde kayıtlı.`;
};

/**
 * Ties every video to the session that makes it, and passes the owner's decision on to that session. `bindingFile`
 * names the session of the videos that carry none of their own; without it nothing is passed on.
 *
 * The review service stays the only record of a decision. What a session is to hear is on disk under one message id
 * before it is sent, and goes again under that id until the session has it: a session takes an id once. Each session
 * hears its decisions in order.
 */
export function createReviewSessions({ bindingFile, file, reviews, send, labelOf, now = Date.now, timers = globalThis, logger = console }) {
  const stored = z.array(messageSchema).safeParse(readJsonRecord(file, 'review messages', logger).messages);
  let messages = stored.success ? stored.data : [];
  let timer = null;
  let isRunning = false;
  let round = null;
  let lastProblem = '';

  const save = () => writeJsonRecord(file, { messages });
  const drop = (message) => {
    messages = messages.filter((entry) => entry !== message);
    save();
  };

  /** Read each time, so a new file counts at once. */
  const readBinding = async () => {
    try {
      const binding = bindingSchema.parse(JSON.parse(await fs.readFile(bindingFile, 'utf8')));
      lastProblem = '';
      return binding;
    } catch (error) {
      const problem = error.code === 'ENOENT' ? '' : error.message;
      if (problem && problem !== lastProblem) logger.warn('[vega] hikaye-review-session.json ignored:', problem);
      lastProblem = problem;
      return undefined;
    }
  };

  const tie = async (board) => {
    const binding = await readBinding();
    const tied = ({ session = binding, ...card }) => (session ? { ...card, session: { ...session, hostLabel: labelOf(session.hostId) } } : card);
    return { ...board, ...Object.fromEntries(GROUPS.map((group) => [group, board[group].map(tied)])) };
  };

  const deliver = async () => {
    const stuck = new Set();
    for (const message of [...messages]) {
      const target = `${message.hostId} ${message.sessionId}`;
      if (!isRunning) return;
      if (stuck.has(target)) continue;
      if (now() - message.at > KEEP_MS) {
        logger.warn('[vega] a video decision never reached its session');
        drop(message);
        continue;
      }
      try {
        await send({ hostId: message.hostId, sessionId: message.sessionId, messageId: message.id, text: message.text }, message.device);
        drop(message);
      } catch (error) {
        // The session is gone for good; anything else may pass.
        if (error.status === 404) drop(message);
        else stuck.add(target);
        logger.warn('[vega] a video decision did not reach its session:', error.message);
      }
    }
  };

  /** One round at a time; what came in during a round gets the next one. */
  const wake = () => {
    timers.clearTimeout(timer);
    if (!isRunning || messages.length === 0) return;
    if (round) {
      round.again = true;
      return;
    }
    const mine = { again: false };
    round = mine;
    void deliver()
      .catch((error) => logger.warn('[vega] video decisions could not be passed on:', error.message))
      .finally(() => {
        round = null;
        if (mine.again) wake();
        else if (isRunning && messages.length > 0) timer = timers.setTimeout(wake, RETRY_MS);
      });
  };

  /** A lost answer may hide a decision that counts; the board tells. */
  const settle = async (input) => {
    try {
      return await reviews.decide(input);
    } catch (error) {
      if (!(error instanceof ReviewError) || error.status !== 502) throw error;
      const board = await reviews.board().catch(() => null);
      const isDone = board?.[GROUP_OF[input?.decision]]?.some(({ story, sha, turn }) => story === input.story && sha === input.sha && turn === input.turn + 1);
      if (!isDone) throw error;
      return board;
    }
  };

  return {
    board: async () => tie(await reviews.board()),
    video: reviews.video,

    /** `device` is where the owner decided. */
    async decide(input, device = {}) {
      const board = await tie(await settle(input));
      // An approval that did not answer the question of the card leaves it waiting, so there is nothing to tell.
      const session = board[GROUP_OF[input.decision]].find(({ story }) => story === input.story)?.session;
      if (!session) return board;
      try {
        messages = [...messages, { id: createMessageId(now()), hostId: session.hostId, sessionId: session.sessionId, text: said(input), device, at: now() }];
        save();
      } catch (error) {
        logger.warn('[vega] a video decision could not be saved for its session:', error.message);
      }
      wake();
      return board;
    },

    start() {
      isRunning = true;
      wake();
    },
    stop() {
      isRunning = false;
      timers.clearTimeout(timer);
    },
  };
}

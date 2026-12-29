import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reviewCard } from './fake-review-service.js';
import { createReviewSessions } from './video-review-sessions.js';
import { ReviewError } from './video-review.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const GROUP_OF = { approve: 'approved', fix: 'fix', trash: 'trash', undo: 'waiting' };
const BINDING = { hostId: 'mac', sessionId: 'ses_story', title: 'Hikâyeler' };
const PHONE = { name: 'Telefon', app: 'mobile', os: 'ios' };

let folder;
let bindingFile;
let world;
let running;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-29T09:00:00Z') });
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'review-sessions-'));
  bindingFile = path.join(folder, 'hikaye-review-session.json');
  fs.writeFileSync(bindingFile, JSON.stringify(BINDING));
  world = { group: 'waiting', card: reviewCard(), sent: [], refuse: () => undefined, logger: { warn: vi.fn() } };
  running = [];
});
afterEach(() => {
  for (const sessions of running) sessions.stop();
  vi.useRealTimers();
  fs.rmSync(folder, { recursive: true, force: true });
});

const board = () => ({ waiting: [], approved: [], fix: [], trash: [], note_limit: 1000, [world.group]: [world.card] });
const start = () => {
  const sessions = createReviewSessions({
    bindingFile,
    file: path.join(folder, 'review-messages.json'),
    reviews: {
      board: async () => {
        if (world.isAway) throw new ReviewError(502, 'unreachable', 'away');
        return board();
      },
      decide: async ({ decision, question }) => {
        if (world.refusal) throw world.refusal;
        if (decision !== 'approve' || question === world.card.question) world.group = GROUP_OF[decision];
        world.card = { ...world.card, turn: world.card.turn + 1 };
        if (world.lost) throw world.lost;
        return board();
      },
    },
    send: async (message, device) => {
      world.sent.push({ ...message, device });
      const error = world.refuse(message);
      if (error) throw error;
    },
    labelOf: (hostId) => ({ mac: 'Mac' })[hostId],
    logger: world.logger,
  });
  running.push(sessions);
  sessions.start();
  return sessions;
};
const order = (decision, note = '') => ({ story: world.card.story, sha: world.card.sha, turn: world.card.turn, decision, note });
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const away = () => new Error('Mac is unreachable');
const firstLines = () => world.sent.map(({ text }) => text.split('\n')[0]);

describe('createReviewSessions', () => {
  it('ties a video to the session of the settings file, or to its own', async () => {
    const sessions = start();
    expect((await sessions.board()).waiting[0].session).toEqual({ ...BINDING, hostLabel: 'Mac' });
    world.card = reviewCard({ session: { hostId: 'pc', sessionId: 'ses_own' } });
    expect((await sessions.board()).waiting[0].session).toEqual({ hostId: 'pc', sessionId: 'ses_own', hostLabel: undefined });
  });

  it.each([['no file', undefined], ['a broken file', '{'], ['a file without a session', '{"hostId":"mac"}']])('decides without a session with %s', async (_name, content) => {
    fs.rmSync(bindingFile);
    if (content) fs.writeFileSync(bindingFile, content);
    const sessions = start();
    expect((await sessions.board()).waiting[0]).not.toHaveProperty('session');
    expect((await sessions.decide(order('approve'), PHONE)).approved).toHaveLength(1);
    await pass(DAY);
    expect(world.sent).toEqual([]);
    expect(world.logger.warn).toHaveBeenCalledTimes(content ? 1 : 0);
  });

  it('passes every decision on once, in the words of the owner', async () => {
    const sessions = start();
    await sessions.decide(order('fix', ' ses biraz daha kısık olsun '), PHONE);
    await sessions.decide(order('undo'), PHONE);
    await sessions.decide(order('trash'), PHONE);
    await sessions.decide(order('undo'), PHONE);
    await sessions.decide(order('approve'), PHONE);
    await pass(DAY);
    expect(firstLines()).toEqual([
      'Düzelt (ornek): ses biraz daha kısık olsun',
      'Karar geri alındı (ornek): video yeniden onay bekliyor.',
      'Çöpe at (ornek).',
      'Karar geri alındı (ornek): video yeniden onay bekliyor.',
      'Onayla (ornek).',
    ]);
    expect(world.sent[0]).toMatchObject({ hostId: 'mac', sessionId: 'ses_story', device: PHONE, messageId: expect.stringMatching(/^msg_[0-9A-Za-z]{26}$/) });
    expect(new Set(world.sent.map(({ messageId }) => messageId)).size).toBe(5);
  });

  it('says publish only when the phone asked that, and nothing about an approval that did not count', async () => {
    world.card = reviewCard({ question: 'publish', publish_at: 1_800_000_000 });
    const sessions = start();
    expect(await sessions.decide(order('approve'), PHONE)).toMatchObject({ approved: [], waiting: [{ turn: 1 }] });
    await sessions.decide({ ...order('approve'), question: 'publish' }, PHONE);
    await pass(DAY);
    expect(firstLines()).toEqual(['Yayınla (ornek).']);
  });

  it('tries again under the same id, in order, also after a restart', async () => {
    world.refuse = away;
    const first = start();
    await first.decide(order('fix', 'kısık'), PHONE);
    await first.decide(order('undo'), PHONE);
    await pass(3 * MINUTE);
    expect(new Set(firstLines())).toEqual(new Set(['Düzelt (ornek): kısık']));
    const [{ messageId }] = world.sent;
    first.stop();
    await pass(DAY);
    world.sent = [];
    world.refuse = () => undefined;
    start();
    await pass(DAY);
    expect(firstLines()).toEqual(['Düzelt (ornek): kısık', 'Karar geri alındı (ornek): video yeniden onay bekliyor.']);
    expect(world.sent[0].messageId).toBe(messageId);
  });

  it('keeps the decision when its session cannot hear it', async () => {
    world.refuse = away;
    expect((await start().decide(order('approve'), PHONE)).approved).toHaveLength(1);
    await pass(8 * DAY);
    const tries = world.sent.length;
    await pass(DAY);
    expect(world.sent).toHaveLength(tries);
  });

  it('lets a deleted session go', async () => {
    world.refuse = () => Object.assign(new Error('Mac: gone'), { status: 404 });
    await start().decide(order('approve'), PHONE);
    await pass(DAY);
    expect(world.sent).toHaveLength(1);
  });

  it('does not hold one session up for another', async () => {
    world.refuse = ({ hostId }) => (hostId === 'mac' ? away() : undefined);
    const sessions = start();
    await sessions.decide(order('approve'), PHONE);
    world.card = reviewCard({ story: 'baska', session: { hostId: 'pc', sessionId: 'ses_own' } });
    await sessions.decide(order('approve'), PHONE);
    await pass(MINUTE);
    expect(world.sent.filter(({ hostId }) => hostId === 'pc')).toHaveLength(1);
  });

  it('passes on nothing that was refused, and what counts although the answer got lost', async () => {
    const sessions = start();
    world.refusal = new ReviewError(409, 'changed', 'Bu video değişti.');
    await expect(sessions.decide(order('approve'), PHONE)).rejects.toMatchObject({ status: 409 });
    world.refusal = new ReviewError(502, 'unreachable', 'away');
    await expect(sessions.decide(order('approve'), PHONE)).rejects.toMatchObject({ status: 502 });
    await pass(DAY);
    expect(world.sent).toEqual([]);
    [world.refusal, world.lost] = [undefined, new ReviewError(502, 'unreachable', 'away')];
    expect((await sessions.decide(order('approve'), PHONE)).approved).toHaveLength(1);
    await pass(DAY);
    expect(world.sent).toHaveLength(1);
  });
});

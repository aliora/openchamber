import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reviewCard } from './fake-review-service.js';
import { createReviewNotices } from './video-review-notices.js';
import { ReviewError } from './video-review.js';

const MINUTE = 60 * 1000;

let folder;
let world;
let running;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-29T09:00:00Z') });
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'review-notices-'));
  world = { waiting: [reviewCard()], stuck: [], accepted: 1, sent: [], looks: 0, logger: { warn: vi.fn() } };
  running = [];
});
afterEach(() => {
  for (const notices of running) notices.stop();
  vi.useRealTimers();
  fs.rmSync(folder, { recursive: true, force: true });
});

const start = () => {
  const notices = createReviewNotices({
    file: path.join(folder, 'review-notices.json'),
    readBoard: async () => {
      world.looks += 1;
      if (world.error) throw world.error;
      return { waiting: world.waiting, stuck: world.stuck };
    },
    push: async (notice) => {
      world.sent.push(notice);
      if (world.pushError) throw world.pushError;
      return { accepted: world.accepted, refusals: [] };
    },
    logger: world.logger,
  });
  running.push(notices);
  notices.start();
  return notices;
};
const pass = (ms) => vi.advanceTimersByTimeAsync(ms);

describe('createReviewNotices', () => {
  it('names the session of the video inside the seal only', async () => {
    world.waiting = [reviewCard({ session: { hostId: 'studio', sessionId: 'ses_video', hostLabel: 'Studio' } })];
    start();
    await pass(MINUTE);
    const [{ sealed, ...open }] = world.sent;
    expect(sealed.data).toEqual({ kind: 'review', story: world.waiting[0].story, sha: world.waiting[0].sha, hostId: 'studio', sessionId: 'ses_video' });
    expect(JSON.stringify(open)).not.toMatch(/studio|ses_video/i);
  });

  it('asks about publishing when the card does', async () => {
    world.waiting = [reviewCard({ question: 'publish', publish_at: 1_800_000_000 })];
    start();
    await pass(MINUTE);
    const [{ sealed, ...open }] = world.sent;
    expect(open.body).toBe('Bir video yayın kararını bekliyor.');
    expect(sealed).toMatchObject({ title: 'Video yayını', body: 'Bir video yayın kararını bekliyor.' });
    // The same video with another question is no news.
    world.waiting = [reviewCard()];
    await pass(MINUTE);
    expect(world.sent).toHaveLength(1);
  });

  it('tells a waiting video once, also after a restart weeks later', async () => {
    const first = start();
    await pass(10 * MINUTE);
    expect(world.sent).toHaveLength(1);
    first.stop();
    await pass(30 * 24 * 60 * MINUTE);
    start();
    await pass(MINUTE);
    expect(world.sent).toHaveLength(1);
  });

  it('tells a new file and a new turn of the same story', async () => {
    start();
    await pass(MINUTE);
    world.waiting = [reviewCard({ sha: 'b'.repeat(64) })];
    await pass(MINUTE);
    world.waiting = [reviewCard({ sha: 'b'.repeat(64), turn: 2 })];
    await pass(MINUTE);
    expect(world.sent).toHaveLength(3);
    expect(new Set(world.sent.map(({ tag }) => tag)).size).toBe(3);
  });

  it('waits until the video has a file', async () => {
    world.waiting = [reviewCard({ sha: '', has_video: false })];
    start();
    await pass(MINUTE);
    expect(world.sent).toEqual([]);
    world.waiting = [reviewCard()];
    await pass(MINUTE);
    expect(world.sent).toHaveLength(1);
  });

  it('keeps the story out of everything Apple and the lock screen show', async () => {
    start();
    await pass(MINUTE);
    const [{ sealed, ...open }] = world.sent;
    expect(JSON.stringify(open)).not.toMatch(/ornek|Örnek|aaaa/);
    expect(`${sealed.title} ${sealed.body}`).not.toMatch(/ornek|Örnek/);
    expect(sealed.data).toEqual({ kind: 'review', story: 'ornek', sha: 'a'.repeat(64) });
  });

  it.each([
    ['no phone took it', { accepted: 0 }],
    ['Apple was away', { pushError: new Error('apple is away') }],
  ])('tries again after five minutes when %s', async (_why, trouble) => {
    Object.assign(world, trouble);
    start();
    await pass(4 * MINUTE);
    expect(world.sent).toHaveLength(1);
    Object.assign(world, { accepted: 1, pushError: null });
    await pass(20 * MINUTE);
    expect(world.sent).toHaveLength(2);
  });

  it('says nothing about a video the owner put back', async () => {
    const notices = start();
    await pass(MINUTE);
    world.waiting = [reviewCard({ turn: 2 })];
    notices.known({ waiting: world.waiting }, 'ornek');
    await pass(5 * MINUTE);
    expect(world.sent).toHaveLength(1);
  });

  describe('stuck work', () => {
    const late = { story: 'ornek', title: 'Örnek hikâye', text: 'Yayın saati geçti, videonun açık olduğu görülemedi' };
    const drawing = { story: 'fener', title: 'fener', text: 'Görsel aşaması bekliyor' };
    beforeEach(() => { world.waiting = []; });

    it('names the video and the reason inside the seal only', async () => {
      world.stuck = [late];
      start();
      await pass(MINUTE);
      expect(world.sent).toHaveLength(1);
      const [{ sealed, ...open }] = world.sent;
      expect(sealed).toEqual({ title: 'Video takıldı', body: `Örnek hikâye: ${late.text}`, data: { kind: 'stuck' } });
      expect(JSON.stringify(open)).not.toMatch(/ornek|Örnek|Yayın saati/);
    });

    it('tells it once, also after a restart days later', async () => {
      world.stuck = [late];
      const first = start();
      await pass(10 * MINUTE);
      first.stop();
      await pass(3 * 24 * 60 * MINUTE);
      start();
      await pass(10 * MINUTE);
      expect(world.sent).toHaveLength(1);
    });

    it('puts what is found at once into one notice and tells only what is new later', async () => {
      world.stuck = [late, { story: '', title: '', text: 'YouTube yüklemesi durdu' }];
      start();
      await pass(MINUTE);
      expect(world.sent.map(({ sealed }) => [sealed.title, sealed.body])).toEqual([['2 iş takıldı', `Örnek hikâye: ${late.text} · YouTube yüklemesi durdu`]]);
      world.stuck = [...world.stuck, drawing];
      await pass(MINUTE);
      expect(world.sent.slice(1).map(({ sealed }) => sealed.body)).toEqual(['fener: Görsel aşaması bekliyor']);
    });

    it('stays quiet when it comes and goes, and tells it again after an hour away', async () => {
      world.stuck = [drawing];
      start();
      await pass(MINUTE);
      for (let round = 0; round < 5; round += 1) {
        world.stuck = [];
        await pass(30 * MINUTE);
        world.stuck = [drawing];
        await pass(30 * MINUTE);
      }
      expect(world.sent).toHaveLength(1);
      world.stuck = [];
      await pass(61 * MINUTE);
      world.stuck = [drawing];
      await pass(MINUTE);
      expect(world.sent).toHaveLength(2);
    });

    it('does not take an unreachable service for solved work', async () => {
      world.stuck = [drawing];
      start();
      await pass(MINUTE);
      world.error = new ReviewError(502, 'unreachable', 'away');
      await pass(3 * 60 * MINUTE);
      world.error = null;
      await pass(MINUTE);
      expect(world.sent).toHaveLength(1);
    });

    it('tries again after five minutes when no phone took it', async () => {
      Object.assign(world, { stuck: [drawing], accepted: 0 });
      start();
      await pass(4 * MINUTE);
      expect(world.sent).toHaveLength(1);
      world.accepted = 1;
      await pass(20 * MINUTE);
      expect(world.sent).toHaveLength(2);
    });
  });

  it('is quiet without a key and logs a failure once', async () => {
    world.error = new ReviewError(404, 'off', 'off');
    start();
    await pass(5 * MINUTE);
    expect(world.logger.warn).not.toHaveBeenCalled();
    world.error = new ReviewError(502, 'unreachable', 'away');
    await pass(5 * MINUTE);
    expect(world.logger.warn).toHaveBeenCalledTimes(1);
    world.error = null;
    await pass(MINUTE);
    expect(world.sent).toHaveLength(1);
  });

  it('runs one round after a stop and a start', async () => {
    const notices = start();
    await pass(MINUTE);
    notices.stop();
    notices.start();
    const before = world.looks;
    await pass(5 * MINUTE);
    expect(world.looks - before).toBeLessThanOrEqual(11);
  });
});

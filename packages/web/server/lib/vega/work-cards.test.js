import { describe, expect, it } from 'vitest';

import { createWorkCards } from './work-cards.js';

const setup = ({ saved = [] } = {}) => {
  const clock = { now: 1000 };
  const published = [];
  const written = [];
  const cards = createWorkCards({ now: () => clock.now, publish: (card) => published.push(card), save: (card) => written.push(card), saved });
  return { cards, clock, published, written, last: () => published.at(-1) };
};
const job = (fields = {}) => ({ id: 'job-1', title: 'Testler', status: 'running', startedAt: 1000, ...fields });

describe('createWorkCards', () => {
  it('shows steps as they come and closes with the end of the work', () => {
    const { cards, clock, last, written } = setup();
    cards.open('Diske bak');
    cards.workStarted();
    cards.toolStarted('a', 'Disk alanına bakıyor');
    expect(last()).toMatchObject({ title: 'Diske bak', status: 'running', startedAt: 1000, steps: [{ text: 'Disk alanına bakıyor', status: 'running' }] });
    cards.toolFinished('a');
    expect(last().steps[0].status).toBe('done');
    clock.now = 5000;
    cards.workEnded('done');
    expect(last()).toMatchObject({ status: 'done', endedAt: 5000 });
    expect(written.map((card) => card.status)).toEqual(['running', 'done']);
    expect(cards.list()).toEqual([last()]);
  });

  it('keeps one line for the same step again and none for a call without words', () => {
    const { cards, last } = setup();
    cards.open('Kayıtlar');
    cards.workStarted();
    cards.toolStarted('a', 'Dosyalara bakıyor');
    cards.toolStarted('b', 'Dosyalara bakıyor');
    cards.toolFinished('a');
    expect(last().steps).toHaveLength(1);
    expect(last().steps[0].status).toBe('running');
    cards.toolFinished('b');
    cards.toolStarted('c', null);
    cards.toolStarted('d', 'Dosyalara bakıyor');
    expect(last().steps).toHaveLength(1);
    cards.toolStarted('e', 'Derliyor');
    expect(last().steps.map(({ text }) => text)).toEqual(['Dosyalara bakıyor', 'Derliyor']);
  });

  it('waits its turn behind the work before it', () => {
    const { cards, last } = setup();
    cards.open('Birinci');
    cards.workStarted();
    cards.open('İkinci');
    expect(last()).toMatchObject({ title: 'İkinci', status: 'queued' });
    cards.toolStarted('a', 'Derliyor');
    expect(last()).toMatchObject({ title: 'Birinci' });
    cards.workEnded('done');
    cards.workStarted();
    expect(last()).toMatchObject({ title: 'İkinci', status: 'running' });
  });

  it('closes work that was answered along with other work, once the session is idle', () => {
    const { cards, clock } = setup();
    cards.open('Durum ne?');
    cards.workStarted();
    cards.open('Detay ver');
    cards.open('Bir de hava');
    expect(cards.underWay()).toHaveLength(3);
    clock.now = 2000;
    cards.workEnded('done');
    expect(cards.underWay()).toEqual([]);
    clock.now = 60_000;
    const id = cards.open('Yeni iş');
    expect(cards.underWay()).toEqual([id]);
    cards.workStarted();
    expect(cards.list()).toMatchObject([
      { status: 'done', endedAt: 2000 },
      { status: 'done', endedAt: 2000 },
      { status: 'done', endedAt: 2000 },
      { title: 'Yeni iş', status: 'running' },
    ]);
  });

  it('keeps work waiting that no turn can have answered yet', () => {
    const { cards, clock } = setup();
    cards.open('Birinci');
    cards.workStarted();
    clock.now = 2000;
    cards.workEnded('done');
    clock.now = 30_000;
    const first = cards.open('Uzaktaki makineye giden');
    clock.now = 60_000;
    const second = cards.open('Ardından gelen');
    expect(cards.underWay()).toEqual([first, second]);
    expect(cards.list().slice(1).map(({ status }) => status)).toEqual(['running', 'queued']);
  });

  it('counts sub-sessions and work left behind as under way until they end', () => {
    const { cards } = setup();
    const id = cards.open('Uzun iş');
    cards.workStarted();
    const next = cards.open('Sıradaki iş');
    cards.detach('old');
    cards.syncJobs([job()]);
    expect(cards.underWay()).toEqual([id, next, 'work-job-1']);
    cards.detachedEnded('old', 'done');
    cards.syncJobs([job({ status: 'done' })]);
    expect(cards.underWay()).toEqual([next]);
  });

  it('nests a sub-session and stays open until it ends', () => {
    const { cards, last } = setup();
    cards.open('Uygulamayı güncelle');
    cards.workStarted();
    cards.syncJobs([job()]);
    cards.jobToolStarted('job-1', 'x', 'Testleri çalıştırıyor');
    expect(last().steps[0]).toMatchObject({ text: 'Testler', status: 'running', steps: [{ text: 'Testleri çalıştırıyor', status: 'running' }] });
    cards.syncJobs([job({ status: 'waiting' })]);
    expect(last()).toMatchObject({ status: 'waiting', steps: [{ status: 'waiting' }] });
    cards.syncJobs([job()]);
    cards.workEnded('done');
    expect(last().status).toBe('running');
    cards.syncJobs([job({ status: 'error' })]);
    expect(last()).toMatchObject({ status: 'done', steps: [{ status: 'error', steps: [{ status: 'done' }] }] });
  });

  it('goes on with the same card when the result of a sub-session wakes the work again', () => {
    const { cards, last } = setup();
    cards.open('Uygulamayı güncelle');
    cards.workStarted();
    cards.syncJobs([job()]);
    cards.workEnded('done');
    cards.syncJobs([job({ status: 'done' })]);
    const { id } = last();
    cards.workStarted();
    expect(last()).toMatchObject({ id, status: 'running' });
    expect(last().endedAt).toBeUndefined();
  });

  it('gives a job nobody handed to the brain a card of its own', () => {
    const { cards, last } = setup();
    cards.syncJobs([job({ startedAt: 400 })]);
    cards.jobToolStarted('job-1', 'x', 'Derliyor');
    expect(last()).toMatchObject({ title: 'Testler', startedAt: 400, status: 'running', steps: [{ text: 'Derliyor' }] });
    cards.jobStopped('job-1');
    cards.syncJobs([job({ status: 'done' })]);
    expect(last().status).toBe('stopped');
    expect(cards.list()).toHaveLength(1);
  });

  it('follows work that outlives the call next to the work of the next one', () => {
    const { cards } = setup();
    cards.open('Uzun iş');
    cards.workStarted();
    cards.toolStarted('a', 'Derliyor');
    cards.open('Sıradaki iş');
    cards.detach('old');
    cards.open('Yeni iş');
    cards.workStarted();
    cards.jobToolFinished('old', 'a');
    cards.jobToolStarted('old', 'b', 'Testleri çalıştırıyor');
    expect(cards.list()).toMatchObject([{ status: 'running', steps: [{ status: 'done' }, { status: 'running' }] }, { status: 'queued' }, { status: 'running', steps: [] }]);
    cards.detachedEnded('old', 'done');
    expect(cards.list()).toMatchObject([{ status: 'done' }, { status: 'running' }, { status: 'running' }]);
    cards.detachedEnded('old', 'error');
    expect(cards.list()).toMatchObject([{ status: 'done' }, { status: 'error' }, { status: 'running' }]);
  });

  it('says where a sub-session is, also once it ended', () => {
    const place = { hostId: 'studio', sessionId: 'ses_1' };
    const { cards } = setup();
    cards.syncJobs([job(place)]);
    cards.jobToolStarted('job-1', 'a', 'Testleri çalıştırıyor');
    expect(cards.list()).toMatchObject([{ status: 'running', ...place }]);
    cards.syncJobs([job({ ...place, status: 'done' })]);
    expect(cards.list()).toMatchObject([{ status: 'done', ...place }]);

    cards.open('Yeni iş');
    cards.workStarted();
    cards.syncJobs([job({ ...place, id: 'job-2' })]);
    cards.syncJobs([job({ ...place, id: 'job-2', status: 'done' })]);
    expect(cards.list()[1].steps).toMatchObject([{ id: 'job-2', status: 'done', ...place }]);
    expect(cards.list()[1].sessionId).toBeUndefined();
  });

  it('stops work no session had taken when the call ended', () => {
    const { cards } = setup();
    cards.open('Hiç başlamayan iş');
    cards.detach(null);
    expect(cards.list()).toMatchObject([{ status: 'stopped' }]);
  });

  it('waits while a page asks the user something', () => {
    const { cards } = setup();
    cards.open('Renk seç');
    cards.workStarted();
    cards.toolStarted('page', 'Cevabını bekliyor', { waits: true });
    expect(cards.list()).toMatchObject([{ status: 'waiting', steps: [{ status: 'waiting' }] }]);
    cards.toolFinished('page');
    expect(cards.list()).toMatchObject([{ status: 'running', steps: [{ status: 'done' }] }]);
  });

  it('takes a card back and forgets everything on clear', () => {
    const { cards, last, written } = setup();
    const id = cards.open('Yanlış anlaşıldı');
    cards.withdraw(id);
    expect(last()).toEqual({ id, status: 'withdrawn' });
    expect(written.at(-1)).toEqual({ id, status: 'withdrawn' });
    expect(cards.list()).toEqual([]);
    cards.open('Yeni');
    cards.clear();
    expect(cards.list()).toEqual([]);
  });

  it('shows work a restart cut off as stopped', () => {
    const { cards } = setup({ saved: [{ id: 'w1', title: 'Eski', status: 'running', startedAt: 1, steps: [{ id: '1', text: 'Derliyor', status: 'running' }] }] });
    expect(cards.list()).toEqual([{ id: 'w1', title: 'Eski', status: 'stopped', startedAt: 1, steps: [{ id: '1', text: 'Derliyor', status: 'stopped' }] }]);
  });

  it('marks what an error or a stop left open', () => {
    const { cards, last } = setup();
    cards.open('Kur');
    cards.workStarted();
    cards.toolStarted('a', 'Derliyor');
    cards.workEnded('error');
    expect(last()).toMatchObject({ status: 'error', steps: [{ status: 'error' }] });
  });

  it('keeps a long work short and counts what it dropped', () => {
    const { cards, last } = setup();
    cards.open('Uzun');
    cards.workStarted();
    for (let index = 0; index < 70; index += 1) cards.toolStarted(`t${index}`, `Adım ${index}`);
    expect(last().steps).toHaveLength(60);
    expect(last().dropped).toBe(10);
  });
});

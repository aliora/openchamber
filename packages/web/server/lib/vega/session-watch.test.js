import { describe, expect, it, vi } from 'vitest';

import { createSessionWatch, formatWatchNews } from './session-watch.js';

const MINUTE = 60_000;

const setup = (summaries) => {
  vi.useFakeTimers({ now: 1_000_000 });
  const hosts = {
    list: () => Object.keys(summaries).map((id) => ({ id })),
    labelOf: (id) => (id === 'msi' ? 'MSI' : 'Mac'),
    getJson: vi.fn(async (hostId) => {
      if (summaries[hostId] instanceof Error) throw summaries[hostId];
      return { sessions: summaries[hostId] };
    }),
  };
  const said = [];
  const watch = createSessionWatch({ hosts, isVegaSession: (_, id) => id === 'vega-home', say: (text) => said.push(text), logger: { warn: vi.fn() } });
  const emit = (type, sessionID, hostId = 'local') => watch.onEvent(hostId, { type, data: { sessionID } });
  const turn = async (sessionID, { ms = MINUTE, ending = 'succeeded', hostId } = {}) => {
    emit('session.execution.started', sessionID, hostId);
    await vi.advanceTimersByTimeAsync(ms);
    emit(`session.execution.${ending}`, sessionID, hostId);
  };
  const settle = () => vi.advanceTimersByTimeAsync(5000);
  return { watch, said, hosts, emit, turn, settle, summaries };
};

const awake = async (summaries) => {
  const env = setup(summaries);
  env.watch.wake();
  await env.settle();
  env.said.length = 0;
  return env;
};

const row = (id, title, state = 'idle', extra = {}) => ({ id, title, state, ...extra });

describe('formatWatchNews', () => {
  it('names three sessions and counts the rest', () => {
    const news = ['A', 'B', 'C', 'D', 'E'].map((name) => ({ kind: 'finished', name }));
    expect(formatWatchNews(news)).toBe('A, B, C ve iki oturum daha bitti.');
  });

  it('says what happened while away before what waits now', () => {
    const news = [{ kind: 'waiting-permission', name: 'Çizim' }, { kind: 'finished', name: 'Rapor' }];
    expect(formatWatchNews(news, { away: true })).toBe('Sen yokken Rapor bitti. Çizim izin bekliyor.');
    expect(formatWatchNews(news.slice(0, 1), { away: true })).toBe('Çizim izin bekliyor.');
  });
});

describe('createSessionWatch', () => {
  it('groups main sessions that end together, with the host of a remote one', async () => {
    const env = await awake({ local: [row('a', 'Rapor')], msi: [row('b', 'Oyun')] });
    await env.turn('a');
    env.emit('session.execution.succeeded', 'b', 'msi');
    await env.settle();
    expect(env.said).toEqual(['Rapor ve MSI üzerinde Oyun bitti.']);
  });

  it('says a failure of any length and stays silent on a short finished turn', async () => {
    const env = await awake({ local: [row('a', 'Rapor', 'failed'), row('b', 'Sohbet')] });
    await env.turn('b', { ms: 3000 });
    await env.turn('a', { ms: 1000, ending: 'failed' });
    await env.settle();
    expect(env.said).toEqual(['Rapor hata verdi.']);
  });

  it('says nothing for workers, Vega sessions and a turn the user stopped', async () => {
    const env = await awake({ local: [row('w', 'İşçi', 'idle', { parentID: 'a' }), row('vega-home', 'Vega'), row('a', 'Rapor')] });
    await env.turn('w');
    await env.turn('vega-home');
    await env.turn('a', { ending: 'interrupted' });
    await env.settle();
    expect(env.said).toEqual([]);
  });

  it('waits for the workers below a manager session', async () => {
    const env = await awake({ local: [row('a', 'Rapor'), row('w', 'İşçi', 'idle', { parentID: 'a' }), row('x', 'Hakem', 'running', { parentID: 'w' })] });
    await env.turn('a');
    await env.settle();
    expect(env.said).toEqual([]);
    env.summaries.local[2].state = 'idle';
    await env.turn('a');
    await env.settle();
    expect(env.said).toEqual(['Rapor bitti.']);
  });

  it.each(['waiting-permission', 'waiting-input'])('does not call a manager finished while a worker is %s', async (state) => {
    const env = await awake({ local: [row('a', 'Rapor'), row('w', 'İşçi', state, { parentID: 'a' })] });
    await env.turn('a');
    await env.settle();
    expect(env.said).toEqual([]);
  });

  it('says a waiting session once, and again only for a new request', async () => {
    const env = await awake({ local: [row('a', 'Çizim', 'waiting-input')] });
    env.emit('form.replied', 'a');
    for (let index = 0; index < 2; index += 1) {
      env.watch.onEvent('local', { type: 'form.created', data: { form: { sessionID: 'a' } } });
      await env.settle();
    }
    expect(env.said).toEqual(['Çizim cevap bekliyor.']);
  });

  it('says nothing when a request was answered before the pause ended', async () => {
    const env = await awake({ local: [row('a', 'Çizim', 'running')] });
    env.emit('permission.asked', 'a');
    await env.settle();
    expect(env.said).toEqual([]);
  });

  it('keeps what happened while asleep for the next wake and tells it once', async () => {
    const env = setup({ local: [row('a', 'Rapor'), row('b', 'Çizim', 'waiting-permission')] });
    await env.turn('a');
    await env.settle();
    expect(env.said).toEqual([]);
    expect(env.hosts.getJson).not.toHaveBeenCalled();
    env.watch.wake();
    await env.settle();
    env.watch.sleep();
    env.watch.wake();
    await env.settle();
    expect(env.said).toEqual(['Sen yokken Rapor bitti. Çizim izin bekliyor.']);
  });

  it('keeps the news of a host that did not answer', async () => {
    const env = await awake({ local: [row('b', 'Çizim')], msi: new Error('MSI is unreachable') });
    await env.turn('a', { hostId: 'msi' });
    await env.settle();
    expect(env.said).toEqual([]);
    env.summaries.msi = [row('a', 'Oyun')];
    env.watch.sleep();
    env.watch.wake();
    await env.settle();
    expect(env.said).toEqual(['Sen yokken MSI üzerinde Oyun bitti.']);
  });

  it('keeps the news when Vega falls asleep before saying it', async () => {
    const env = await awake({ local: [row('a', 'Rapor')] });
    await env.turn('a');
    env.watch.sleep();
    await env.settle();
    expect(env.said).toEqual([]);
    env.watch.wake();
    await env.settle();
    expect(env.said).toEqual(['Sen yokken Rapor bitti.']);
  });
});

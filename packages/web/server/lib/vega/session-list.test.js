import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionList } from './session-list.js';

const HOUR = 60 * 60 * 1000;
const NOW = 10 * 24 * HOUR;

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: NOW }));
afterEach(() => vi.useRealTimers());

const setup = ({ rows = [], down = [], hidden = [] } = {}) => {
  const sessions = { local: rows, garden: [] };
  const hosts = {
    list: () => [{ id: 'local', label: 'Mac', online: true }, { id: 'garden', label: 'Bahçe', online: !down.includes('garden') }],
    getJson: vi.fn(async (id) => {
      if (down.includes(id)) throw new Error('unreachable');
      return { sessions: sessions[id] };
    }),
  };
  const publish = vi.fn();
  const list = createSessionList({ hosts, publish, isHidden: (_host, id) => hidden.includes(id), isWatched: () => true });
  return { hosts, publish, list, sessions, last: () => publish.mock.calls.at(-1)?.[0] };
};
const row = (id, state, fields = {}) => ({ id, title: id, state, updatedAt: NOW, ...fields });

describe('createSessionList', () => {
  it('lists each machine with its open and lately finished sessions, a silent machine said so', async () => {
    const { list, last } = setup({
      down: ['garden'],
      hidden: ['talker'],
      rows: [
        row('parent', 'idle', { updatedAt: 1 }),
        row('child', 'running', { parentID: 'parent' }),
        row('asks', 'waiting-permission'),
        row('broken', 'failed'),
        row('fresh', 'idle', { updatedAt: NOW - HOUR }),
        row('old', 'idle', { updatedAt: 1 }),
        row('talker', 'running'),
      ],
    });
    await list.refresh();
    const [mac, garden] = last();
    expect(garden).toEqual({ id: 'garden', label: 'Bahçe', online: false, sessions: [] });
    expect(mac.online).toBe(true);
    expect(mac.sessions.map(({ id, status }) => [id, status])).toEqual([['child', 'running'], ['asks', 'waiting'], ['broken', 'error'], ['fresh', 'done'], ['parent', 'done']]);
    expect(mac.sessions[0].parentID).toBe('parent');
    expect(list.current()).toEqual(last());
  });

  it('masks titles and follows the last step of a session', async () => {
    const { list, last } = setup({ rows: [row('s', 'running', { title: 'password=hunter2secret bak' })] });
    await list.refresh();
    list.toolCalled('local', 's', 'Derliyor');
    await vi.advanceTimersByTimeAsync(2100);
    expect(last()[0].sessions[0].step).toBe('Derliyor');
    expect(JSON.stringify(last())).not.toContain('hunter2');
  });

  it('reads again soon after a session changed, once for many events, and says nothing when all is as before', async () => {
    const { list, hosts, publish, sessions, last } = setup({ rows: [row('s', 'running')] });
    await list.refresh();
    for (let index = 0; index < 5; index += 1) list.onEvent('local', { type: 'session.execution.succeeded' });
    list.onEvent('local', { type: 'session.text.delta' });
    sessions.local = [row('s', 'idle')];
    await vi.advanceTimersByTimeAsync(2100);
    expect(hosts.getJson).toHaveBeenCalledTimes(3);
    expect(last()[0].sessions[0].status).toBe('done');
    list.onEvent('local', { type: 'session.execution.succeeded' });
    await vi.advanceTimersByTimeAsync(2100);
    expect(publish).toHaveBeenCalledTimes(3);
  });

  it('keeps the newer reading when an older one answers late', async () => {
    const { list, hosts, last } = setup({ down: ['garden'] });
    const answers = [];
    hosts.getJson.mockImplementation((id) => (id === 'local' ? new Promise((resolve) => answers.push(resolve)) : Promise.reject(new Error('unreachable'))));
    void list.refresh();
    void list.refresh();
    answers[1]({ sessions: [row('new', 'running')] });
    answers[0]({ sessions: [row('old', 'running')] });
    await vi.advanceTimersByTimeAsync(0);
    expect(last()[0].sessions.map(({ id }) => id)).toEqual(['new']);
  });

  it('asks no machine while nobody shows the list', async () => {
    const { hosts } = setup();
    const list = createSessionList({ hosts, publish: vi.fn(), isHidden: () => false, isWatched: () => false });
    list.onEvent('local', { type: 'session.execution.succeeded' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(hosts.getJson).not.toHaveBeenCalled();
  });
});

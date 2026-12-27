import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createComposerWatch } from './composer-watch.js';

const HERE = { hostId: 'pi5', sessionId: 'ses_1' };

describe('the choices of an open session', () => {
  let state;
  let sent;
  let watch;
  const read = vi.fn(async () => ({ ...state }));
  beforeEach(() => {
    vi.useFakeTimers();
    state = { mode: 'manual' };
    sent = [];
    read.mockClear();
    watch = createComposerWatch({ read, send: (ws, message) => sent.push([ws, message.mode]), logger: { warn: vi.fn() } });
  });
  afterEach(() => {
    watch.dispose();
    vi.useRealTimers();
  });

  it('are told at once and again only when they changed, wherever that was', async () => {
    await watch.open('ws', HERE);
    await vi.advanceTimersByTimeAsync(9000);
    expect(sent).toEqual([['ws', 'manual']]);
    state = { mode: 'auto' };
    await vi.advanceTimersByTimeAsync(4000);
    expect(sent.at(-1)).toEqual(['ws', 'auto']);
  });

  it('are read soon after an event and at once after an order, of this session only', async () => {
    await watch.open('ws', HERE);
    state = { mode: 'auto' };
    watch.onEvent('pi5', 'ses_2', { type: 'session.execution.started' });
    watch.changed('mac', 'ses_1');
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(1);
    watch.onEvent('pi5', 'ses_1', { type: 'session.execution.started' });
    await vi.advanceTimersByTimeAsync(300);
    expect(sent).toHaveLength(2);
    state = { mode: 'plan' };
    watch.changed('pi5', 'ses_1');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(3);
  });

  it('are not told to a client that left, and a machine that is away is asked again', async () => {
    read.mockRejectedValueOnce(new Error('away'));
    await watch.open('ws', HERE);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(4000);
    expect(sent).toHaveLength(1);
    watch.close('ws');
    state = { mode: 'auto' };
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOpenSessions } from './open-sessions.js';

const HERE = { hostId: 'msi', sessionId: 'ses_1' };

describe('a session on a phone screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const read = vi.fn(async (_ws, place) => ({ ...place, reading: read.mock.calls.length }));
    const send = vi.fn();
    return { read, send, open: createOpenSessions({ read, send }) };
  };

  it('is read at once and again when it changed, once for a burst', async () => {
    const { read, send, open } = setup();
    await open.open('phone', HERE);
    expect(send).toHaveBeenCalledTimes(1);
    open.onEvent('msi', 'ses_1', 'session.execution.succeeded');
    open.onEvent('msi', 'ses_1', 'form.created');
    open.onEvent('msi', 'ses_1', 'session.text.delta');
    open.onEvent('msi', 'ses_2', 'session.execution.succeeded');
    open.onEvent('pi', 'ses_1', 'session.execution.succeeded');
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    open.hostChanged('msi');
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('is left alone once closed or replaced by another', async () => {
    const { read, send, open } = setup();
    await open.open('phone', HERE);
    open.onEvent('msi', 'ses_1', 'session.execution.succeeded');
    await open.open('phone', { hostId: 'msi', sessionId: 'ses_2' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    open.close('phone');
    open.hostChanged('msi');
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('never sends an older reading after a newer one', async () => {
    const { read, send, open } = setup();
    let finish;
    read.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    void open.open('phone', HERE);
    void open.open('phone', HERE);
    expect(read).toHaveBeenCalledTimes(1);
    finish({ reading: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([, { reading }]) => reading)).toEqual([1, 2]);
  });
});

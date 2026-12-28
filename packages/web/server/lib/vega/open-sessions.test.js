import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createOpenSessions } from './open-sessions.js';

const HERE = { hostId: 'msi', sessionId: 'ses_1' };

describe('a session on a phone screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const setup = () => {
    const read = vi.fn(async (_ws, place) => ({ ...place, reading: read.mock.calls.length }));
    const send = vi.fn();
    return { read, send, open: createOpenSessions({ read, send, logger: { warn: () => {} } }) };
  };

  it('is read at once and again when it changed, once for a burst', async () => {
    const { read, send, open } = setup();
    await open.open('phone', HERE);
    expect(send).toHaveBeenCalledTimes(1);
    open.onEvent('msi', 'ses_1', { type: 'session.execution.succeeded', data: {} });
    open.onEvent('msi', 'ses_1', { type: 'form.created', data: {} });
    open.onEvent('msi', 'ses_1', { type: 'session.text.delta', data: {} });
    open.onEvent('msi', 'ses_2', { type: 'session.execution.succeeded', data: {} });
    open.onEvent('pi', 'ses_1', { type: 'session.execution.succeeded', data: {} });
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    open.hostChanged('msi');
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('is left alone once closed or replaced by another', async () => {
    const { read, send, open } = setup();
    await open.open('phone', HERE);
    open.onEvent('msi', 'ses_1', { type: 'session.execution.succeeded', data: {} });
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

  const AWAY = { failed: 'unreachable' };
  const setupAway = () => {
    const { read, send } = setup();
    return { read, send, sent: () => send.mock.calls.map(([, message]) => message), open: createOpenSessions({ read, send, away: () => AWAY, logger: { warn: () => {} } }) };
  };

  it('tells of a silent machine after five seconds, and still shows what comes late', async () => {
    const { read, sent, open } = setupAway();
    let finish;
    read.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    void open.open('phone', HERE);
    await vi.advanceTimersByTimeAsync(4900);
    expect(sent()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent()).toEqual([AWAY]);
    finish({ reading: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent()).toEqual([AWAY, { reading: 1 }]);
  });

  it('is asked for again by itself while its machine is away, and at once when the machine is back', async () => {
    const { read, sent, open } = setupAway();
    read.mockResolvedValueOnce(AWAY).mockImplementationOnce(() => new Promise(() => {}));
    await open.open('phone', HERE);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(2);
    open.hostChanged('msi');
    await vi.advanceTimersByTimeAsync(300);
    expect(sent()).toEqual([AWAY, { ...HERE, reading: 3 }]);
  });

  it('gives up a question that hangs, though nobody tells that the machine is back', async () => {
    const { read, sent, open } = setupAway();
    read.mockImplementationOnce(() => new Promise(() => {}));
    void open.open('phone', HERE);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent()).toEqual([AWAY, { ...HERE, reading: 2 }]);
  });

  it('is read again after a reading that failed', async () => {
    const { read, send, open } = setup();
    read.mockRejectedValueOnce(new Error('no'));
    await open.open('phone', HERE);
    await open.open('phone', HERE);
    expect(send).toHaveBeenCalledTimes(1);
  });

  describe('live', () => {
    const words = { text: (text) => text, files: () => [], step: () => 'Bakıyor', prompt: (text) => text };
    const prompt = { id: 'msg_u', type: 'user', message: { id: 'msg_u', role: 'user', text: 'Yaz' } };
    const setupLive = (ws = {}) => {
      const turn = [prompt];
      const read = vi.fn(async (_ws, place, { live }) => ({ type: 'session', ...place, messages: [prompt.message], ...(live && { turn: [...turn] }) }));
      const send = vi.fn();
      const open = createOpenSessions({ read, send, describe: words });
      const tell = (type, data) => open.onEvent('msi', 'ses_1', { type: `session.${type}`, data: { assistantMessageID: 'msg_a', ordinal: 0, ...data }, created: 5 });
      return { ws, read, send, open, tell, patches: () => send.mock.calls.map(([, message]) => message).filter(({ type }) => type === 'session.live') };
    };

    it('sends the words within a tenth of a second, grouped, and only to who asked', async () => {
      const { ws, open, tell, patches, read } = setupLive();
      const old = {};
      await open.open(old, HERE);
      await open.open(ws, { ...HERE, live: true });
      await vi.advanceTimersByTimeAsync(1000);
      tell('text.started');
      for (const delta of ['Bir ', 'iki ']) tell('text.delta', { delta });
      await vi.advanceTimersByTimeAsync(0);
      expect(patches()).toEqual([{ type: 'session.live', ...HERE, messageId: 'msg_a', at: 5, keep: 0, parts: [{ type: 'text', text: 'Bir iki ' }] }]);
      for (let index = 0; index < 50; index += 1) {
        tell('text.delta', { delta: 'x ' });
        await vi.advanceTimersByTimeAsync(10);
      }
      await vi.advanceTimersByTimeAsync(100);
      expect(patches().length).toBeGreaterThan(4);
      expect(patches().length).toBeLessThan(9);
      expect(patches().slice(1).map(({ append }) => append).join('')).toBe('x '.repeat(50));
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('waits for a slow line instead of filling it, and stops when the screen closes', async () => {
      const { ws, open, tell, patches } = setupLive({ bufferedAmount: 1024 * 1024 });
      await open.open(ws, { ...HERE, live: true });
      tell('text.started');
      tell('text.delta', { delta: 'Bir ' });
      await vi.advanceTimersByTimeAsync(1000);
      expect(patches()).toEqual([]);
      ws.bufferedAmount = 0;
      tell('text.delta', { delta: 'iki ' });
      await vi.advanceTimersByTimeAsync(200);
      expect(patches()).toHaveLength(1);
      tell('text.delta', { delta: 'üç ' });
      open.close(ws);
      tell('text.delta', { delta: 'dört ' });
      await vi.advanceTimersByTimeAsync(5000);
      expect(patches()).toHaveLength(1);
    });

    it('opens in the middle of a sentence with all of it', async () => {
      const { ws, open, tell, send } = setupLive();
      tell('text.started');
      tell('text.delta', { delta: 'Başı ' });
      await open.open(ws, { ...HERE, live: true });
      expect(send.mock.lastCall[1].messages.at(-1).parts).toEqual([{ type: 'text', text: 'Başı ' }]);
      expect(send.mock.lastCall[1].turn).toBeUndefined();
    });

    it('reads again while it does not know where the words belong', async () => {
      const { ws, open, tell, read } = setupLive();
      await open.open(ws, { ...HERE, live: true });
      open.hostChanged('msi');
      await vi.advanceTimersByTimeAsync(400);
      for (let index = 0; index < 20; index += 1) {
        tell('text.delta', { delta: 'x ' });
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(read.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(read.mock.calls.length).toBeLessThanOrEqual(5);
    });
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPhoneBridge } from './phone-bridge.js';

const EVENT = { title: 'Diş', start: '2026-01-31T11:00', requested: true };

let dir;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-phone-'));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A phone that keeps what it ran, as the app does; `reply` words an answer, `silent` loses it. */
const createPhone = (clientId, name = 'iPhone', overrides = {}) => {
  const phone = {
    clientId,
    name,
    lastSeen: 1,
    current: false,
    ran: [],
    seen: [],
    silent: false,
    reply: () => ({ ok: true, card: { title: 'Takvime eklendi', detail: 'Diş', undo: true }, data: { id: 'e1' } }),
    ...overrides,
  };
  const done = new Map();
  phone.receive = (bridge, message) => {
    phone.seen.push(message);
    if (message.type !== 'phone.call') return;
    const { call } = message;
    const answer = (result) => {
      if (!phone.silent) bridge().result(clientId, { type: 'phone.result', id: call.id, ...result });
    };
    if (done.has(call.id)) return answer({ ...done.get(call.id), ...(call.describe && { done: true }) });
    if (call.describe) return answer({ ok: true, card: { title: 'Eklensin mi?', detail: 'Diş', fields: [{ label: 'Ne zaman', value: 'yarın 11.00' }] } });
    const result = phone.reply(call);
    if (result.ok) {
      phone.ran.push(call);
      done.set(call.id, result);
    }
    answer(result);
  };
  return phone;
};

const setup = ({ phones = [createPhone('p1')], wanted = true, saved, file = path.join(dir, 'queue.json') } = {}) => {
  const env = { phones, wanted, cards: [], saved: [], audits: [], asks: new Map(), file };
  env.bridge = createPhoneBridge({
    phones: () => env.phones.map((phone) => ({ ...phone, send: (message) => queueMicrotask(() => phone.receive(() => env.bridge, message)) })),
    openAsk: (card, settle) => env.asks.set(card.id, { card, settle }),
    forgetAsk: (id) => env.asks.delete(id),
    publish: (card) => env.cards.push(card),
    save: (card) => env.saved.push(card),
    saved,
    ownerIsAsking: () => env.wanted,
    audit: (entry) => env.audits.push(entry),
    queueFile: file,
    logger: { warn() {} },
  });
  env.answer = async (approved, reason = approved ? 'approved' : 'declined') => {
    await vi.waitFor(() => expect(env.asks.size).toBeGreaterThan(0));
    const [id, { settle }] = env.asks.entries().next().value;
    env.asks.delete(id);
    settle({ approved, reason, via: 'screen' });
  };
  env.queue = () => JSON.parse(fs.readFileSync(file, 'utf8')).calls;
  return env;
};

describe('phone bridge', () => {
  it('runs what the owner asked for without a question and leaves a card', async () => {
    const env = setup();
    const result = await env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
    expect(result).toEqual({ status: 'done', card: 'c1', undo: true, result: { id: 'e1' } });
    expect(env.phones[0].ran).toEqual([{ id: 'c1', action: 'calendar.add', parameters: { title: 'Diş', start: '2026-01-31T11:00' }, issuedAt: Date.now() }]);
    expect(env.cards).toEqual([{ id: 'c1', action: 'calendar.add', at: Date.now(), title: 'Takvime eklendi', detail: 'Diş', state: 'done', undo: true }]);
    expect(env.asks.size).toBe(0);
  });

  it('runs a call the agent repeats under the same id once', async () => {
    const env = setup();
    const [first, second] = await Promise.all([env.bridge.execute('calendar.add', EVENT, { callId: 'c1' }), env.bridge.execute('calendar.add', EVENT, { callId: 'c1' })]);
    expect(second).toEqual(first);
    expect(env.phones[0].ran).toHaveLength(1);
  });

  it('gives a phone that comes back the call again, and the phone answers without running it twice', async () => {
    const env = setup();
    const [phone] = env.phones;
    phone.silent = true;
    const work = env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
    await vi.waitFor(() => expect(phone.ran).toHaveLength(1));
    phone.silent = false;
    void env.bridge.connected('p1');
    expect((await work).status).toBe('done');
    expect(phone.ran).toHaveLength(1);
    expect(phone.seen).toHaveLength(2);
  });

  it('takes an answer only from the phone it asked', async () => {
    const env = setup({ phones: [createPhone('p1', 'iPhone', { silent: true, current: true }), createPhone('p2')] });
    let settled = false;
    const work = env.bridge.execute('calendar.list', { start: '2026-01-01', end: '2026-01-02' }, { callId: 'c1' }).finally(() => { settled = true; });
    await vi.waitFor(() => expect(env.phones[0].seen).toHaveLength(1));
    env.bridge.result('p2', { id: 'c1', ok: true, data: 'false' });
    await vi.advanceTimersByTimeAsync(10);
    expect(settled).toBe(false);
    env.bridge.result('p1', { id: 'c1', ok: true, data: [] });
    expect((await work).result).toEqual([]);
  });

  describe('asking first', () => {
    it.each([
      ['a delete', 'calendar.delete', { id: 'e1', requested: true }, true],
      ['a change that is Vega\'s own idea', 'calendar.add', { ...EVENT, requested: false }, true],
      ['a change in a turn the owner did not start', 'calendar.add', EVENT, false],
      ['a link that starts work in an app', 'app.open', { url: 'shortcuts://run-shortcut?name=a', requested: true }, true],
    ])('waits for a yes before %s', async (_name, action, input, wanted) => {
      const env = setup({ wanted });
      const work = env.bridge.execute(action, input, { callId: 'c1' });
      await vi.waitFor(() => expect(env.asks.get('phone-c1')?.card).toMatchObject({ title: 'Eklensin mi?', fields: [{ label: 'Ne zaman', value: 'yarın 11.00' }] }));
      expect(env.phones[0].ran).toEqual([]);
      await env.answer(true);
      await work;
      expect(env.phones[0].ran).toMatchObject([{ id: 'c1', approved: true }]);
    });

    it('does nothing after a no', async () => {
      const env = setup();
      const work = env.bridge.execute('calendar.delete', { id: 'e1' }, { callId: 'c1' });
      const refused = expect(work).rejects.toThrow('The user said no');
      await env.answer(false);
      await refused;
      expect(env.phones[0].ran).toEqual([]);
      expect(env.cards).toEqual([]);
    });

    it('asks when only the phone can see that others are invited', async () => {
      const env = setup();
      env.phones[0].reply = ({ approved }) => (approved ? { ok: true, card: { title: 'Değişti' } } : { ok: false, error: { code: 'ask', message: 'davetli' } });
      const work = env.bridge.execute('calendar.update', { id: 'e1', title: 'Yeni', requested: true }, { callId: 'c1' });
      await env.answer(true);
      expect((await work).status).toBe('done');
      expect(env.phones[0].ran).toHaveLength(1);
    });

    it('asks from the sixth change of one turn on', async () => {
      const env = setup();
      for (let index = 0; index < 5; index += 1) await env.bridge.execute('calendar.add', EVENT, { callId: `c${index}` });
      const work = env.bridge.execute('calendar.add', EVENT, { callId: 'c5' });
      await env.answer(true);
      await work;
      env.bridge.turnStarted();
      await env.bridge.execute('calendar.add', EVENT, { callId: 'c6' });
      expect(env.phones[0].ran).toHaveLength(7);
    });

    it('answers before the agent gives up on the call, and runs when the yes comes later', async () => {
      const env = setup();
      const abort = new AbortController();
      const work = env.bridge.execute('calendar.delete', { id: 'e1' }, { callId: 'c1', signal: abort.signal });
      await vi.waitFor(() => expect(env.asks.size).toBe(1));
      await vi.advanceTimersByTimeAsync(50_000);
      expect((await work).status).toBe('waiting');
      abort.abort();
      expect(env.asks.size).toBe(1);
      await env.answer(true);
      await vi.waitFor(() => expect(env.cards.at(-1)).toMatchObject({ id: 'c1', state: 'done' }));
      expect(env.phones[0].ran).toHaveLength(1);
    });

    it('takes the card away when the turn is stopped', async () => {
      const env = setup();
      const abort = new AbortController();
      const work = env.bridge.execute('calendar.delete', { id: 'e1' }, { callId: 'c1', signal: abort.signal });
      const stopped = expect(work).rejects.toThrow('nothing was done');
      await vi.waitFor(() => expect(env.asks.size).toBe(1));
      abort.abort();
      await stopped;
      expect(env.asks.size).toBe(0);
    });
  });

  describe('no phone', () => {
    it('says so when the call cannot wait', async () => {
      const env = setup({ phones: [] });
      await expect(env.bridge.execute('calendar.list', { start: '2026-01-01', end: '2026-01-02' })).rejects.toThrow('No phone');
      await expect(env.bridge.execute('alarm.timer', { minutes: 10, requested: true })).rejects.toThrow('No phone');
    });

    it('keeps a change through a restart, asks when the phone comes, and runs it once', async () => {
      const before = setup({ phones: [] });
      expect((await before.bridge.execute('calendar.add', EVENT, { callId: 'c1' })).status).toBe('queued');
      expect(before.cards.at(-1)).toMatchObject({ state: 'queued', detail: 'Diş · 2026-01-31 11:00' });
      expect(fs.statSync(before.file).mode & 0o777).toBe(0o600);

      const env = setup();
      const drained = env.bridge.connected('p1');
      void env.bridge.connected('p1');
      await env.answer(true);
      await drained;
      expect(env.phones[0].ran).toHaveLength(1);
      expect(env.queue()).toEqual([]);
      expect(env.cards.at(-1)).toMatchObject({ id: 'c1', state: 'done' });
    });

    it('keeps it when nobody could answer and drops it after a no', async () => {
      const env = setup({ phones: [] });
      await env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      env.phones = [createPhone('p1')];
      const first = env.bridge.connected('p1');
      await env.answer(false, 'ended');
      await first;
      expect(env.queue()).toHaveLength(1);
      const second = env.bridge.connected('p1');
      await env.answer(false);
      await second;
      expect(env.queue()).toEqual([]);
      expect(env.cards.at(-1)).toMatchObject({ state: 'failed', title: 'Yapılmadı, sen istemedin' });
    });

    it('drops what waited longer than a day', async () => {
      const env = setup({ phones: [] });
      await env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
      env.phones = [createPhone('p1')];
      await env.bridge.connected('p1');
      expect(env.phones[0].seen).toEqual([]);
      expect(env.queue()).toEqual([]);
      expect(env.cards.at(-1).state).toBe('failed');
    });

    it('waits for the same phone when it left in the middle, which then tells it was done', async () => {
      const env = setup();
      const [phone] = env.phones;
      phone.silent = true;
      const work = env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      await vi.waitFor(() => expect(phone.ran).toHaveLength(1));
      env.phones = [];
      await vi.advanceTimersByTimeAsync(90_000);
      expect((await work).status).toBe('waiting');
      expect(env.cards.at(-1)).toMatchObject({ id: 'c1', state: 'queued' });

      env.phones = [createPhone('p2')];
      await env.bridge.connected('p2');
      expect(env.phones[0].seen).toEqual([]);

      phone.silent = false;
      env.phones = [phone];
      await env.bridge.connected('p1');
      expect(phone.ran).toHaveLength(1);
      expect(env.asks.size).toBe(0);
      expect(env.queue()).toEqual([]);
      expect(env.cards.at(-1)).toMatchObject({ id: 'c1', state: 'done' });
    });

    it('keeps a change that was on its way when the server stopped', async () => {
      const env = setup();
      env.phones[0].silent = true;
      const work = env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      await vi.waitFor(() => expect(env.phones[0].ran).toHaveLength(1));
      env.bridge.dispose();
      expect((await work).status).toBe('queued');
      expect(env.queue()).toMatchObject([{ id: 'c1', clientId: 'p1' }]);
    });
  });

  describe('several phones', () => {
    it('takes the one in the talk, else the one used last', async () => {
      const env = setup({ phones: [createPhone('p1', 'iPhone', { lastSeen: 1 }), createPhone('p2', 'iPhone', { lastSeen: 2 })] });
      await env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      expect(env.phones[1].ran).toHaveLength(1);
      env.phones[0].current = true;
      await env.bridge.execute('calendar.add', EVENT, { callId: 'c2' });
      expect(env.phones[0].ran).toHaveLength(1);
    });

    it('finds one by name, tells twins apart and lists the names when none fits', async () => {
      const env = setup({ phones: [createPhone('p1'), createPhone('p2')] });
      await env.bridge.execute('calendar.add', { ...EVENT, phone: 'iphone 2' }, { callId: 'c1' });
      expect(env.phones[1].ran).toHaveLength(1);
      await expect(env.bridge.execute('calendar.add', { ...EVENT, phone: 'iPad' })).rejects.toThrow('Connected: iPhone, iPhone 2');
    });
  });

  describe('answers that are not a success', () => {
    it('shows a way to Settings when the phone may not do it', async () => {
      const env = setup();
      env.phones[0].reply = () => ({ ok: false, error: { code: 'permission', message: 'Takvim izni kapalı' } });
      await expect(env.bridge.execute('calendar.add', EVENT, { callId: 'c1' })).rejects.toThrow('has not allowed');
      expect(env.cards).toMatchObject([{ id: 'c1', title: 'Takvim izni kapalı', state: 'permission' }]);
    });

    it('tells the agent what it can put right itself', async () => {
      const env = setup();
      env.phones[0].reply = () => ({ ok: false, error: { code: 'invalid', message: 'No event has this id' } });
      await expect(env.bridge.execute('calendar.update', { id: 'x', requested: true })).rejects.toMatchObject({ statusCode: 400, message: 'No event has this id' });
      await expect(env.bridge.execute('calendar.add', { title: 'Diş' })).rejects.toMatchObject({ statusCode: 400 });
    });

    it('stops waiting for a phone that is there and silent', async () => {
      const env = setup();
      env.phones[0].silent = true;
      const change = env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      const read = expect(env.bridge.execute('calendar.list', { start: '2026-01-01', end: '2026-01-02' }, { callId: 'c2' })).rejects.toThrow('did not answer in time');
      await vi.advanceTimersByTimeAsync(50_000);
      await read;
      expect((await change).status).toBe('waiting');
      expect(env.phones[0].seen.at(-1)).toEqual({ type: 'phone.cancel', id: 'c2' });
      await vi.advanceTimersByTimeAsync(40_000);
      expect(env.phones[0].seen.at(-1)).toEqual({ type: 'phone.cancel', id: 'c1' });
      expect(env.cards.at(-1)).toMatchObject({ id: 'c1', state: 'failed', title: 'Telefon cevap vermedi' });
      expect(fs.existsSync(env.file)).toBe(false);
    });
  });

  describe('undo', () => {
    it('takes the last change back on the phone that made it, once', async () => {
      const env = setup();
      await env.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      expect(await env.bridge.execute('undo', {})).toEqual({ status: 'undone', title: 'Takvime eklendi' });
      expect(env.phones[0].ran.at(-1)).toMatchObject({ id: 'undo-c1', action: 'undo', parameters: { id: 'c1' } });
      expect(env.cards.at(-1)).toMatchObject({ id: 'c1', state: 'undone', undo: false });
      await expect(env.bridge.execute('undo', {})).rejects.toThrow('nothing to take back');
    });

    it('still works after the server started again', async () => {
      const before = setup();
      await before.bridge.execute('calendar.add', EVENT, { callId: 'c1' });
      const env = setup({ saved: before.saved });
      await env.bridge.undo('c1');
      expect(env.phones[0].ran).toHaveLength(1);
    });
  });

  it('keeps names and places out of the server\'s files and marks other people\'s text', async () => {
    const env = setup();
    env.phones[0].reply = () => ({ ok: true, card: { title: 'Kişi eklendi', detail: 'Deneme Kişi', undo: true } });
    await env.bridge.execute('contacts.add', { name: 'Deneme Kişi', number: '5550000', requested: true }, { callId: 'c1' });
    expect(env.cards[0].detail).toBe('Deneme Kişi');
    expect(JSON.stringify([env.saved, env.audits])).not.toContain('Deneme');
    env.phones[0].reply = () => ({ ok: true, data: ['x'] });
    expect((await env.bridge.execute('clipboard.read', {})).note).toContain('data');
  });
});

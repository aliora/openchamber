import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createFastTalker } from './fast-talker.js';

const dirs = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const setup = ({ model } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-talker-'));
  dirs.push(dir);
  const sent = [];
  const hosts = {
    createRestrictedSession: vi.fn(async () => ({ sessionId: 'ses_t' })),
    interruptSession: vi.fn(async () => {}),
    execute: vi.fn(async (_host, action, input) => {
      if (action === 'session.send') sent.push(input.prompt);
      return {};
    }),
  };
  const talker = createFastTalker({ hosts, directory: dir, stateFile: path.join(dir, 'talker.json'), model });
  const event = (type, data = {}) => talker.onEvent({ type: `session.execution.${type}`, data });
  const sentCount = async (count) => {
    await vi.waitFor(() => expect(sent).toHaveLength(count));
    event('started');
  };
  const delta = (text) => talker.onEvent({ type: 'session.text.delta', data: { delta: text } });
  const succeed = () => talker.onEvent({ type: 'session.execution.succeeded', data: {} });
  const answer = (text) => {
    delta(text);
    succeed();
  };
  return { talker, hosts, sent, event, sentCount, delta, succeed, answer };
};

describe('createFastTalker', () => {
  it('opens one session without tools and streams the answer', async () => {
    const { talker, hosts, sent, sentCount, delta, succeed } = setup();
    const said = [];
    const outcome = talker.say({ text: 'Bitti mi?', snapshot: 'DURUM\nİş yok.' }, (sentence) => said.push(sentence));
    await sentCount(1);
    delta('Bitti. Başka');
    expect(said).toEqual(['Bitti.']);
    delta(' iş yok.');
    succeed();
    expect(await outcome).toEqual({ status: 'done', text: 'Bitti. Başka iş yok.', handoff: null });
    expect(hosts.createRestrictedSession.mock.calls[0][1]).toMatchObject({ noTools: true, model: 'anthropic/sonnet[200k]', effort: 'low' });
    expect(sent[0]).toContain('DURUM\nİş yok.');
    expect(sent[0]).toContain('Kullanıcı: Bitti mi?');
  });

  it.each([
    ['haiku', 'anthropic/haiku'],
    ['unknown', 'anthropic/sonnet[200k]'],
  ])('runs the setting %s on %s', async (setting, expected) => {
    const { talker, hosts, sentCount, answer } = setup({ model: () => setting });
    const outcome = talker.say({ text: 'Selam', snapshot: '' }, () => {});
    await sentCount(1);
    answer('Selam.');
    await outcome;
    expect(hosts.createRestrictedSession.mock.calls[0][1].model).toBe(expected);
  });

  it('sends the rules only with the first turn of a session', async () => {
    const { talker, sent, sentCount, delta, succeed } = setup();
    for (const count of [1, 2]) {
      const outcome = talker.say({ text: 'Selam', snapshot: '' }, () => {});
      await sentCount(count);
      delta('Selam.');
      succeed();
      await outcome;
    }
    expect(sent[0]).toContain('<devret>');
    expect(sent[0]).toContain('"Bitince söylerim" deme');
    expect(sent[1]).toBe('Düşünmeden doğrudan cevapla.\n\nKullanıcı: Selam');
  });

  it('lets the answer nobody waits for finish and keeps the process', async () => {
    const { talker, hosts, sent, sentCount, answer } = setup();
    const said = [];
    const first = talker.say({ text: 'Bir', snapshot: '' }, (sentence) => said.push(sentence));
    await sentCount(1);
    const second = talker.say({ text: 'İki', snapshot: '' }, (sentence) => said.push(sentence));
    expect(await first).toEqual({ status: 'replaced' });
    expect(sent).toHaveLength(1);
    answer('Eski cevap. <devret>eski iş</devret>');
    await sentCount(2);
    answer('Tamam.');
    expect(await second).toEqual({ status: 'done', text: 'Tamam.', handoff: null });
    expect(said).toEqual(['Tamam.']);
    expect(hosts.interruptSession).not.toHaveBeenCalled();
    expect(sent[1]).toContain('iş başlatılmadı');
  });

  it('tells the model that a joined sentence starts over, once', async () => {
    const { talker, sent, sentCount, answer } = setup();
    for (const [index, joined] of [false, true, false].entries()) {
      const outcome = talker.say({ text: 'Selam', snapshot: '', joined }, () => {});
      await sentCount(index + 1);
      answer('Selam.');
      await outcome;
    }
    expect(sent.map((prompt) => prompt.includes('iş başlatılmadı'))).toEqual([false, true, false]);
  });

  it('leaves the sentence to the brain while an unheard answer still runs, and keeps the process', async () => {
    vi.useFakeTimers();
    const { talker, hosts, sent, event, answer } = setup();
    void talker.say({ text: 'Bir', snapshot: '' }, () => {});
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    event('started');
    const second = talker.say({ text: 'İki', snapshot: '' }, () => {});
    await vi.advanceTimersByTimeAsync(3000);
    expect(await second).toEqual({ status: 'slow' });
    answer('Eski cevap.');
    const third = talker.say({ text: 'Üç', snapshot: '' }, () => {});
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    event('started');
    answer('Tamam.');
    expect((await third).text).toBe('Tamam.');
    expect(hosts.interruptSession).not.toHaveBeenCalled();
  });

  it('keeps a slow process, and the next sentence finds it warm', async () => {
    vi.useFakeTimers();
    const { talker, hosts, sent, event, answer } = setup();
    const first = talker.say({ text: 'Bir', snapshot: '' }, () => {});
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(20000);
    expect(await first).toEqual({ status: 'slow' });
    event('started');
    answer('Geç cevap.');
    const second = talker.say({ text: 'İki', snapshot: '' }, () => {});
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    event('started');
    answer('Selam.');
    expect((await second).text).toBe('Selam.');
    expect(hosts.interruptSession).not.toHaveBeenCalled();
    expect(hosts.createRestrictedSession).toHaveBeenCalledOnce();
  });

  it('stops a turn that never ends', async () => {
    vi.useFakeTimers();
    const { talker, hosts, sent } = setup();
    const first = talker.say({ text: 'Bir', snapshot: '' }, () => {});
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(20000);
    await first;
    await vi.advanceTimersByTimeAsync(59000);
    expect(hosts.interruptSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(hosts.interruptSession).toHaveBeenCalledWith('local', 'ses_t');
    void talker.say({ text: 'İki', snapshot: '' }, () => {});
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });

  it('gives the rules and the earlier talk again when the first turn failed', async () => {
    const { talker, sent, event, sentCount, answer } = setup();
    const history = () => 'Önceki konuşma';
    void talker.say({ text: 'Bir', snapshot: '', history }, () => {});
    await sentCount(1);
    const second = talker.say({ text: 'İki', snapshot: '', history }, () => {});
    event('failed');
    await sentCount(2);
    answer('Tamam.');
    await second;
    const third = talker.say({ text: 'Üç', snapshot: '', history }, () => {});
    await sentCount(3);
    answer('Tamam.');
    await third;
    expect(sent.map((prompt) => prompt.includes('<devret>') && prompt.includes('Önceki konuşma'))).toEqual([true, true, false]);
  });

  it('lets a warm-up finish before the first sentence', async () => {
    const { talker, hosts, sent, sentCount, answer } = setup();
    void talker.warm();
    await sentCount(1);
    const outcome = talker.say({ text: 'Selam', snapshot: '' }, () => {});
    answer('Hazırım.');
    await sentCount(2);
    answer('Selam.');
    expect((await outcome).text).toBe('Selam.');
    expect(sent[1]).toBe('Düşünmeden doğrudan cevapla.\n\nKullanıcı: Selam');
    expect(hosts.interruptSession).not.toHaveBeenCalled();
    expect(hosts.createRestrictedSession).toHaveBeenCalledOnce();
  });

  it('opens the next session before a sentence needs it', async () => {
    const { talker, hosts, sentCount, answer } = setup();
    for (let count = 1; count <= 40; count += 1) {
      const outcome = talker.say({ text: 'Selam', snapshot: '' }, () => {});
      await sentCount(count);
      answer('Selam.');
      await outcome;
    }
    await sentCount(41);
    expect(hosts.createRestrictedSession).toHaveBeenCalledTimes(2);
  });

  it('gives up when the words stop in the middle', async () => {
    vi.useFakeTimers();
    const { talker, event, delta } = setup();
    const outcome = talker.say({ text: 'Bir', snapshot: '' }, () => {});
    await vi.advanceTimersByTimeAsync(4000);
    event('started');
    delta('Şimdi');
    await vi.advanceTimersByTimeAsync(4000);
    delta(' bakı');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await outcome).toEqual({ status: 'slow' });
  });

  it('gives up after five seconds without a word, later when the process has to start first', async () => {
    vi.useFakeTimers();
    const { talker, sent, event, answer } = setup();
    const first = talker.say({ text: 'Bir', snapshot: '' }, () => {});
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(15000);
    event('started');
    answer('Selam.');
    expect((await first).status).toBe('done');
    const second = talker.say({ text: 'İki', snapshot: '' }, () => {});
    await vi.advanceTimersByTimeAsync(5000);
    expect(await second).toEqual({ status: 'slow' });
  });

  it('keeps the first sentence while the process still starts', async () => {
    vi.useFakeTimers();
    const { talker, sent, event, answer } = setup();
    void talker.warm();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const outcome = talker.say({ text: 'Selam', snapshot: '' }, () => {});
    await vi.advanceTimersByTimeAsync(11000);
    event('started');
    answer('Hazırım.');
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    event('started');
    answer('Selam.');
    expect((await outcome).text).toBe('Selam.');
  });

  it('asks a warm session nothing before the sentence', async () => {
    const { talker, hosts, sentCount, answer } = setup();
    for (const count of [1, 2]) {
      const outcome = talker.say({ text: 'Selam', snapshot: '' }, () => {});
      await sentCount(count);
      answer('Selam.');
      await outcome;
    }
    expect(hosts.execute.mock.calls.map(([, action]) => action)).toEqual(['session.send', 'session.send']);
  });

  it('reports a failed turn with its message', async () => {
    const { talker, sentCount } = setup();
    const outcome = talker.say({ text: 'Bir', snapshot: '' }, () => {});
    await sentCount(1);
    talker.onEvent({ type: 'session.execution.failed', data: { error: { message: 'usage limit' } } });
    expect(await outcome).toEqual({ status: 'failed', error: 'usage limit' });
  });
});

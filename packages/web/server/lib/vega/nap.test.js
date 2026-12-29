import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NOTHING_NEW_LINE, createNap, napLine, wakeSummary } from './nap.js';

const card = (title, status, endedAt, id = title) => ({ id, title, status, startedAt: 1, endedAt, steps: [] });
const ended = (extra = {}) => ({ since: 100, held: [], cutOff: [], ...extra });
const summary = (cards = [], news = [], extra = {}, nap = {}) => wakeSummary(ended(nap), { cards, news, ...extra });

describe('what is said on waking', () => {
  it('says so when nothing happened', () => {
    expect(summary([card('Eski iş', 'done', 50), card('Süren iş', 'running')])).toBe(NOTHING_NEW_LINE);
  });

  it('tells what waits first, then errors, then what is done, in two sentences', () => {
    const text = summary(
      [card('Raporu hazırla', 'done', 200), card('Yedeği al', 'error', 200), card('Dosyayı taşı', 'waiting')],
      [{ kind: 'finished', name: 'Arayüz' }],
      { approvalOpen: true },
    );
    expect(text).toBe('Bir işlem onayını bekliyor, Dosyayı taşı işi seni bekliyor, Yedeği al işi hata verdi. Raporu hazırla ve Arayüz işleri bitti.');
  });

  it('counts instead of naming many, and keeps marks in a title from ending the sentence', () => {
    expect(summary(['a', 'b', 'c', 'd'].map((title) => card(title, 'done', 200)))).toBe('4 iş bitti.');
    expect(summary([card('Bak. Sonra yaz!', 'done', 200)])).toBe('Bak Sonra yaz işi bitti.');
    expect(summary([card('Dosyayı oku, sonra toplamı söyle', 'done', 200)])).toBe('Dosyayı oku işi bitti.');
  });

  it('tells a question of the brain and work a restart cut off', () => {
    expect(summary([card('Derle', 'stopped', undefined, 'j1')], [], {}, { cutOff: ['j1'], held: [{ source: 'brain', text: 'Hangisi olsun?' }] })).toBe(
      'Sana bir sorum var, Derle işi yarıda kaldı.',
    );
  });

  it('tells a question still open and the sessions that ended with nobody to hear it', () => {
    const news = [{ kind: 'finished', name: 'Arayüz' }, { kind: 'question', name: 'Eski soru' }];
    expect(summary([], [{ kind: 'question', name: 'Sunucu' }], { questionOpen: true }, { held: [{ text: 'x', news }] })).toBe(
      'Sana bir sorum var, Sunucu işi seni bekliyor. Arayüz işi bitti.',
    );
  });

  it('names the hour of waking in the line before sleep', () => {
    expect(napLine()).toBe('Tamam, uyuyorum. Seni dinlemiyorum ama gerekirse konuşurum.');
    expect(napLine(new Date(2026, 3, 15, 9, 5).getTime())).toBe('Tamam, uyuyorum, uyanma saatim 09:05. Seni dinlemiyorum ama gerekirse konuşurum.');
  });
});

describe('nap state', () => {
  let dir;
  let file;
  beforeEach(() => {
    vi.useFakeTimers();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-nap-'));
    file = path.join(dir, 'nap.json');
  });
  afterEach(() => {
    vi.useRealTimers();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const create = (onTimeUp = vi.fn(), logger = { warn: vi.fn() }) => createNap({ file, onTimeUp, logger });

  it('survives a restart with its end and what was held', () => {
    const until = Date.now() + 3600_000;
    const first = create();
    first.start(until, ['j1', 'j2']);
    first.follow(['j1']);
    first.hold({ role: 'vega', text: 'Bitti.' });
    first.dispose();
    const onTimeUp = vi.fn();
    const second = create(onTimeUp);
    second.resume();
    expect(second.current()).toEqual({ since: expect.any(Number), until });
    vi.advanceTimersByTime(3599_000);
    expect(onTimeUp).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(onTimeUp).toHaveBeenCalledOnce();
    expect(second.end()).toMatchObject({ held: [{ text: 'Bitti.' }], cutOff: ['j1'] });
    expect(fs.existsSync(file)).toBe(false);
    expect(second.end()).toBeNull();
  });

  it('remembers over a restart which work was told, until the nap is over', () => {
    const first = create();
    first.start();
    first.tell(['w1']);
    first.tell(['w1', 'w2']);
    first.hold({ text: 'Bitti.', tells: ['w3'] });
    first.dispose();
    const second = create();
    second.resume();
    expect([second.keeps('w3'), second.keeps('w1')]).toEqual([true, false]);
    expect(second.end()).toMatchObject({ told: ['w1', 'w2'] });
    second.start();
    expect(second.end().told).toEqual([]);
  });

  it('ends at once when its hour passed while the server was off', () => {
    const first = create();
    first.start(Date.now() + 1000);
    first.dispose();
    vi.advanceTimersByTime(5000);
    const onTimeUp = vi.fn();
    create(onTimeUp).resume();
    vi.advanceTimersByTime(0);
    expect(onTimeUp).toHaveBeenCalledOnce();
  });

  it('is awake when the saved nap is unreadable', () => {
    fs.writeFileSync(file, '{');
    const logger = { warn: vi.fn() };
    expect(create(undefined, logger).current()).toBeNull();
    expect(logger.warn).toHaveBeenCalledOnce();
  });
});

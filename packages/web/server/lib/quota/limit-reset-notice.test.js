import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLimitResetNotice } from './limit-reset-notice.js';

const WORK = { id: 'work', label: 'Work' };
const DEFAULT = { id: 'default', label: 'Default' };
const RESET = { grantId: 'reset-1', expiresAt: Date.parse('2026-12-25T08:00:00Z'), weeklyResetsAt: null };

let root;
beforeEach(async () => { root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'limit-reset-')); });
afterEach(async () => {
  vi.restoreAllMocks();
  await fsPromises.rm(root, { recursive: true, force: true });
});

const start = (emitNotification, settings = { locale: 'en' }) => createLimitResetNotice({
  fsPromises,
  filePath: path.join(root, 'notices.json'),
  readSettings: async () => settings,
  emitNotification,
});
const delivered = () => vi.fn(async () => ({ status: 200, body: { delivered: true } }));

describe('limit reset notice', () => {
  it('announces a reset once, also for simultaneous reads and after a restart', async () => {
    const emit = delivered();
    const notice = start(emit);
    await Promise.all([notice({ account: WORK, limitReset: RESET }), notice({ account: WORK, limitReset: RESET })]);
    await start(emit)({ account: WORK, limitReset: RESET });

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].showWhenFocused).toBe(true);
    expect(emit.mock.calls[0][0].body).toContain('Claude (Work)');
    expect(emit.mock.calls[0][0].body).toMatch(/Dec 25, 2026/);
  });

  it('announces each account and each new grant separately', async () => {
    const emit = delivered();
    const notice = start(emit);
    await notice({ account: WORK, limitReset: RESET });
    await notice({ account: DEFAULT, limitReset: RESET });
    await notice({ account: WORK, limitReset: { ...RESET, grantId: 'reset-2' } });
    expect(emit).toHaveBeenCalledTimes(3);
    expect(emit.mock.calls[1][0].body).toMatch(/^Claude: /);
  });

  it('writes in the interface language and leaves out an unknown date', async () => {
    const emit = delivered();
    await start(emit, { locale: 'tr' })({ account: WORK, limitReset: { ...RESET, expiresAt: null } });
    expect(emit.mock.calls[0][0]).toMatchObject({
      title: 'Claude limit sıfırlama hakkı geldi',
      body: 'Claude (Work): Kullanım bölümünde bir limit sıfırlama hakkın var.',
    });
  });

  it('tries again after a rate-limited or failed notice, without rejecting', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const emit = vi.fn()
      .mockResolvedValueOnce({ status: 429 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ status: 200 });
    const notice = start(emit);
    for (let read = 0; read < 4; read += 1) await notice({ account: WORK, limitReset: RESET });
    expect(emit).toHaveBeenCalledTimes(3);
  });
});

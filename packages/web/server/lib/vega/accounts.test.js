import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createAccountChoice, createAccountTools, formatReset } from './accounts.js';

const NOW = new Date(2026, 11, 20, 23, 50).getTime();
const HOUR = 3_600_000;

const fakeHosts = ({ busy = [], broken = [], signedOut = [] } = {}) => ({
  list: () => [
    { id: 'local', label: 'Mac' },
    { id: 'msi', label: 'MSI' },
  ],
  getJson: vi.fn(async (hostId, route) => {
    if (route === '/api/engines/claude/accounts') {
      return { supported: true, data: [{ id: 'default', label: 'Default', isDefault: true }, { id: `${hostId}-p`, label: 'demo personal', isDefault: false }] };
    }
    if (route === '/api/engines/codex/accounts') return { supported: true, data: [{ id: 'default', label: 'Default', isDefault: true }] };
    const status = /^\/api\/engines\/claude\/accounts\/([^/]+)\/auth\/status$/.exec(route);
    if (status) return { loggedIn: !signedOut.includes(decodeURIComponent(status[1])) };
    if (route === '/api/engines/antigravity/accounts') throw new Error('unknown engine');
    if (route.startsWith('/api/quota/codex')) throw new Error('not configured');
    const personal = route.endsWith('-p');
    return {
      ok: true,
      planLabel: personal ? 'max' : 'team',
      usage: {
        windows: {
          '5h': { remainingPercent: personal ? 31 : 0, resetAt: NOW + (personal ? 3 * HOUR : 10 * 60_000) },
          '7d': { remainingPercent: personal ? 73 : 70, resetAt: NOW + 5 * 24 * HOUR },
        },
      },
    };
  }),
  setSessionAccount: vi.fn(async (hostId, sessionId) => {
    if (busy.includes(sessionId)) throw new Error('This session is still answering. Switch its account once it is done.');
    if (broken.includes(sessionId)) throw new Error('Session not found');
    return {};
  }),
});

const memoryChoice = (initial = {}) => {
  const choice = { ...initial };
  return { get: (hostId) => choice[hostId] ?? 'default', set: vi.fn((hostId, id) => (choice[hostId] = id)) };
};

const toolsFor = (hosts, choice = memoryChoice()) => createAccountTools({ hosts, choice, vegaSessions: (hostId) => (hostId === 'local' ? ['mgr-1', 'brain-1', 'job-1'] : []), now: () => NOW });

describe('formatReset', () => {
  it('says the time within a day and the weekday later', () => {
    expect(formatReset(NOW + 10 * 60_000, NOW)).toBe('00:00');
    expect(formatReset(NOW + 5 * 24 * HOUR, NOW)).toBe('Cuma 23:50');
    expect(formatReset(null, NOW)).toBeNull();
  });
});

describe('createAccountTools', () => {
  it('lists every engine\'s accounts on every machine with both quota windows and which one Vega uses', async () => {
    const { accounts } = await toolsFor(fakeHosts()).listAccounts({}, null);
    expect(accounts.filter((account) => account.engine === 'Claude')).toHaveLength(4);
    expect(accounts[0]).toEqual({
      host: 'Mac',
      host_id: 'local',
      engine: 'Claude',
      id: 'default',
      label: 'Default',
      host_default: true,
      vega_uses: true,
      plan: 'team',
      five_hour: { left_percent: 0, resets: '00:00' },
      weekly: { left_percent: 70, resets: 'Cuma 23:50' },
      note: null,
    });
    expect(accounts.find((account) => account.engine === 'Codex' && account.host === 'Mac')).toMatchObject({ five_hour: null, note: 'kota okunamadı' });
    expect(accounts.some((account) => account.engine === 'Antigravity')).toBe(false);
    expect((await toolsFor(fakeHosts()).listAccounts({}, 'msi')).accounts.every((account) => account.host === 'MSI')).toBe(true);
  });

  it('offers the account with room when Vega\'s own is full, and none when Vega already uses it', async () => {
    expect(await toolsFor(fakeHosts()).alternative('local')).toMatchObject({ label: 'demo personal', five_hour: { left_percent: 31 } });
    expect(await toolsFor(fakeHosts(), memoryChoice({ local: 'local-p' })).alternative('local')).toBeNull();
  });

  it('prepares the switch as a gated action that moves Vega\'s sessions, keeps the choice and says which stay behind', async () => {
    const hosts = fakeHosts({ busy: ['job-1'] });
    const choice = memoryChoice();
    const tools = toolsFor(hosts, choice);
    expect(await tools.switchAccount({ account: 'kimse' }, 'local')).toMatchObject({ ok: false, reason: 'böyle bir Claude hesabı yok', accounts: ['Default', 'demo personal'] });
    expect(await tools.switchAccount({ account: 'default' }, 'local')).toMatchObject({ ok: false, reason: 'Vega zaten Default hesabında' });

    const prepared = await tools.switchAccount({ account: 'personal' }, 'local');
    expect(prepared.action).toMatchObject({ kind: 'switch_account', hostId: 'local', irreversible: false, confirm: "Vega'yı demo personal hesabına geçiriyorum." });
    expect(hosts.setSessionAccount).not.toHaveBeenCalled();
    expect(await prepared.action.run()).toEqual({ line: '1 oturum şu an çalıştığı için eski hesapta bitecek.' });
    expect(choice.set).toHaveBeenCalledWith('local', 'local-p');
    expect(hosts.setSessionAccount.mock.calls.map(([, sessionId, accountId]) => [sessionId, accountId])).toEqual([
      ['mgr-1', 'local-p'],
      ['brain-1', 'local-p'],
      ['job-1', 'local-p'],
    ]);
  });
});

describe('switching to an account that cannot run Vega', () => {
  it('does not offer an account nobody signed in to', async () => {
    const choice = memoryChoice();
    const tools = toolsFor(fakeHosts({ signedOut: ['local-p'] }), choice);
    expect(await tools.switchAccount({ account: 'personal' }, 'local')).toEqual({ ok: false, reason: 'demo personal hesabına giriş yapılmamış; önce ekrandan giriş yap' });
    expect(choice.set).not.toHaveBeenCalled();
  });

  it('keeps the old account when the target signed out before the card was approved', async () => {
    const signedOut = [];
    const hosts = fakeHosts({ signedOut });
    const choice = memoryChoice();
    const prepared = await toolsFor(hosts, choice).switchAccount({ account: 'personal' }, 'local');
    signedOut.push('local-p');

    await expect(prepared.action.run()).rejects.toThrow('demo personal hesabına giriş yapılmamış; önce ekrandan giriş yap');
    expect(choice.set).not.toHaveBeenCalled();
    expect(hosts.setSessionAccount).not.toHaveBeenCalled();
  });

  it('tells a session that could not move apart from one that is still answering', async () => {
    const hosts = fakeHosts({ busy: ['job-1'], broken: ['brain-1'] });
    const prepared = await toolsFor(hosts).switchAccount({ account: 'personal' }, 'local');
    expect(await prepared.action.run()).toEqual({ line: '1 oturum şu an çalıştığı için eski hesapta bitecek. 1 oturum geçirilemedi: Session not found.' });
  });
});

describe('createAccountChoice', () => {
  it('keeps the account per host across restarts and starts on the host default', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-accounts-')), 'vega', 'accounts.json');
    const first = createAccountChoice(file);
    expect(first.get('local')).toBe('default');
    first.set('local', 'acc-2');
    expect(createAccountChoice(file).get('local')).toBe('acc-2');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});

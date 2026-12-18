import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agyKeepsAccountApart, agyLogSizes, waitUntilAgyKeepsAccountApart } from './account-guard.js';

const FILE_STORAGE = 'composite_token_storage.go:176] Using file-based token storage because SSH session detected\n';
const FORCED_FILE_STORAGE = 'composite_token_storage.go:207] Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\n';
const KEYCHAIN = 'ChainedAuth: authenticated via keyring (effective: keyring)\n';

describe('Antigravity account guard', () => {
  let home;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-guard-')); });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
  const log = (name, text) => {
    fs.mkdirSync(path.join(home, 'log'), { recursive: true });
    fs.appendFileSync(path.join(home, 'log', name), text);
  };
  const alive = { exitCode: null, signalCode: null };

  it('reads only what was logged after the sizes were taken', () => {
    expect(agyLogSizes(home)).toEqual(new Map());
    log('cli-1.log', FILE_STORAGE);
    const sizes = agyLogSizes(home);
    expect(agyKeepsAccountApart(home, sizes)).toBe(false);
    log('cli-1.log', 'ChainedAuth: authenticated via keyring\n');
    expect(agyKeepsAccountApart(home, sizes)).toBe(false);
    const later = agyLogSizes(home);
    log('cli-2.log', FILE_STORAGE);
    expect(agyKeepsAccountApart(home, later)).toBe(true);
  });

  it('waits for a running process to log the file-based token storage', async () => {
    const sizes = agyLogSizes(home);
    setTimeout(() => log('cli-1.log', FILE_STORAGE), 30);
    expect(await waitUntilAgyKeepsAccountApart(home, sizes, { child: alive, intervalMs: 10 })).toBe(true);
  });

  it('gives up on a process that keeps running without that line', async () => {
    log('cli-1.log', FILE_STORAGE);
    const sizes = agyLogSizes(home);
    log('cli-1.log', 'ChainedAuth: authenticated via keyring\n');
    expect(await waitUntilAgyKeepsAccountApart(home, sizes, { child: alive, timeoutMs: 50, intervalMs: 10 })).toBe(false);
  });

  it('accepts the file-storage line of agy 1.5.17 and of earlier versions', () => {
    for (const line of [FORCED_FILE_STORAGE, FILE_STORAGE]) {
      const sizes = agyLogSizes(home);
      log('cli-1.log', line);
      expect(agyKeepsAccountApart(home, sizes)).toBe(true);
    }
  });

  it('refuses a run that signed in from the Keychain even if it also logged file storage', async () => {
    const sizes = agyLogSizes(home);
    log('cli-1.log', FORCED_FILE_STORAGE + KEYCHAIN);
    expect(agyKeepsAccountApart(home, sizes)).toBe(false);
    const started = Date.now();
    expect(await waitUntilAgyKeepsAccountApart(home, sizes, { child: alive, timeoutMs: 5000, intervalMs: 10 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EngineAccounts } from '../engine/accounts.js';
import { limitResetTerminalCommand } from './limit-reset-terminal.js';

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

const fixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "limit reset's $(touch x) "));
  roots.push(root);
  const accounts = new EngineAccounts({ root });
  const executable = path.join(root, 'claude');
  fs.writeFileSync(executable, '#!/bin/sh\nprintf "%s|" "$CLAUDE_CONFIG_DIR" "$ANTHROPIC_API_KEY" "$AWS_PROFILE" "$#" "$@"\n', { mode: 0o755 });
  return { root, accounts, executable, resolveExecutable: async () => ({ command: executable, isWindows: false }) };
};
const decode = (command) => Buffer.from(command.split(' ').at(-1), 'base64').toString('utf16le');

describe('limit reset terminal command', () => {
  it.skipIf(process.platform === 'win32')('opens the named account with its own sign-in and only pre-fills the command', async () => {
    const { root, accounts, resolveExecutable } = fixture();
    const work = accounts.create('claude', "Work'; touch y; '");
    const env = { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'ambient', AWS_PROFILE: 'ambient' };
    const command = await limitResetTerminalCommand(accounts, work.id, { env, resolveExecutable });
    expect(command).not.toContain('touch y');
    expect(command).not.toContain('ambient');
    const seen = execFileSync('/bin/sh', ['-c', command], { cwd: root, env, encoding: 'utf8' });
    expect(seen).toBe(`${accounts.home('claude', work.id)}|||2|--prefill|/limit-reset|`);
    expect(fs.existsSync(path.join(root, 'x'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('leaves the environment of the default account alone', async () => {
    const { root, accounts, resolveExecutable } = fixture();
    const env = { PATH: process.env.PATH, ANTHROPIC_API_KEY: 'ambient', CLAUDE_CONFIG_DIR: '/custom' };
    const command = await limitResetTerminalCommand(accounts, 'default', { env, resolveExecutable });
    expect(execFileSync('/bin/sh', ['-c', command], { cwd: root, env, encoding: 'utf8' })).toBe('/custom|ambient||2|--prefill|/limit-reset|');
  });

  it('encodes the Windows command, so no shell reads its quotes', async () => {
    const { accounts } = fixture();
    const work = accounts.create('claude', 'Work');
    const resolveExecutable = async () => ({ command: "C:\\Users\\O'Neil\\claude.cmd", isWindows: true });
    const command = await limitResetTerminalCommand(accounts, work.id, { env: { AWS_PROFILE: 'ambient' }, resolveExecutable });
    expect(command).toMatch(/^powershell\.exe -NoProfile -EncodedCommand [A-Za-z0-9+/=]+$/);
    const script = decode(command);
    expect(script).toContain('Remove-Item Env:ANTHROPIC_API_KEY');
    expect(script).toContain('Remove-Item Env:AWS_PROFILE');
    expect(script).toContain(`$env:CLAUDE_CONFIG_DIR='${accounts.home('claude', work.id).replaceAll("'", "''")}'`);
    expect(script).toMatch(/& 'C:\\Users\\O''Neil\\claude\.cmd' --prefill '\/limit-reset'$/);
  });

  it('has no command without Claude Code and rejects an unknown account', async () => {
    const { accounts, resolveExecutable } = fixture();
    expect(await limitResetTerminalCommand(accounts, 'default', { resolveExecutable: async () => ({ command: 'claude', isWindows: false }) })).toBeNull();
    expect(await limitResetTerminalCommand(accounts, 'default', { resolveExecutable: async () => ({ command: 'claude.cmd', isWindows: true }) })).toBeNull();
    await expect(limitResetTerminalCommand(accounts, 'missing', { resolveExecutable })).rejects.toMatchObject({ status: 404 });
  });
});

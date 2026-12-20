import { afterAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { authCommand } from './commands-auth.js';
import { base32Decode, createUiTotp, generateHotp, timeStep } from '../../server/lib/ui-auth/ui-totp.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-cli-auth-test-'));

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const createHarness = (name) => {
  const storeFile = path.join(dataDir, `${name}.json`);
  const lines = [];
  let printedQr = '';
  const answers = [];
  const dependencies = {
    createUiTotp: () => createUiTotp({ storeFile }),
    log: (line) => lines.push(line),
    printQr: async (text) => {
      printedQr = text;
    },
    prompt: async () => {
      const next = answers.shift();
      return typeof next === 'function' ? next() : next;
    },
  };
  const currentCode = () => {
    const secret = new URL(printedQr).searchParams.get('secret');
    return generateHotp(base32Decode(secret), timeStep(Date.now()));
  };
  return { storeFile, lines, answers, dependencies, currentCode, output: () => lines.join('\n') };
};

describe('openchamber auth totp', () => {
  it('sets up with a QR code and prints recovery codes once the code matches', async () => {
    const harness = createHarness('setup');
    harness.answers.push('000000', () => harness.currentCode());

    await authCommand({}, 'totp', 'setup', harness.dependencies);

    expect(fs.existsSync(harness.storeFile)).toBe(true);
    expect(harness.output()).toContain('did not match');
    expect(harness.output().match(/^ {2}[a-z2-7]{5}-[a-z2-7]{5}$/gm)).toHaveLength(10);
  });

  it('stays off after three wrong codes', async () => {
    const harness = createHarness('wrong');
    harness.answers.push('000000', '111111', '222222');

    await expect(authCommand({}, 'totp', 'setup', harness.dependencies)).rejects.toThrow('was not turned on');
    expect(fs.existsSync(harness.storeFile)).toBe(false);
  });

  it('reports status without the secret and turns off', async () => {
    const harness = createHarness('status');
    harness.answers.push(() => harness.currentCode());
    await authCommand({}, 'totp', 'setup', harness.dependencies);
    const secret = JSON.parse(fs.readFileSync(harness.storeFile, 'utf8')).secret;

    harness.lines.length = 0;
    await authCommand({}, 'totp', 'status', harness.dependencies);
    expect(harness.output()).toContain('is on (recovery codes left: 10)');
    expect(harness.output()).not.toContain(secret);

    await authCommand({}, 'totp', 'disable', harness.dependencies);
    expect(fs.existsSync(harness.storeFile)).toBe(false);
  });

  it('rejects unknown subcommands', async () => {
    const harness = createHarness('usage');
    await expect(authCommand({}, 'oauth', 'status', harness.dependencies)).rejects.toThrow('Unknown auth subcommand');
    await expect(authCommand({}, 'totp', 'reset', harness.dependencies)).rejects.toThrow('Unknown auth totp action');
  });
});

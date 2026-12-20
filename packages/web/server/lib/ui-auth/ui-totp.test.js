import { afterAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  base32Decode,
  base32Encode,
  createUiTotp,
  generateHotp,
  timeStep,
} from './ui-totp.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-ui-totp-test-'));

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let storeCounter = 0;
const nextStoreFile = () => path.join(dataDir, `totp-${storeCounter += 1}.json`);

const createClock = (startMs) => {
  let current = startMs;
  return {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
  };
};

const codeAt = (secret, nowMs, drift = 0) => generateHotp(base32Decode(secret), timeStep(nowMs) + drift);

const enable = (clock, storeFile = nextStoreFile()) => {
  const totp = createUiTotp({ storeFile, now: clock.now });
  const setup = totp.beginSetup({ account: 'test-host' });
  const recoveryCodes = totp.finishSetup(setup.setupId, codeAt(setup.secret, clock.now()));
  // Past the step consumed by setup and the one after, so drift tests start clean.
  clock.advance(60_000);
  return { totp, setup, recoveryCodes, storeFile };
};

describe('TOTP primitives', () => {
  it('matches the RFC 6238 SHA-1 test vectors', () => {
    const secret = Buffer.from('12345678901234567890', 'ascii');
    const vectors = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];
    for (const [seconds, expected] of vectors) {
      expect(generateHotp(secret, timeStep(seconds * 1000), 8)).toBe(expected);
    }
  });

  it('round-trips base32', () => {
    const bytes = Buffer.from('12345678901234567890', 'ascii');
    const encoded = base32Encode(bytes);
    expect(encoded).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(encoded.toLowerCase())).toEqual(bytes);
  });
});

describe('createUiTotp', () => {
  it('stays off until the first code from the new secret is confirmed', () => {
    const clock = createClock(1_700_000_000_000);
    const storeFile = nextStoreFile();
    const totp = createUiTotp({ storeFile, now: clock.now });
    const setup = totp.beginSetup({ account: 'test-host' });

    expect(setup.otpauthUrl.startsWith('otpauth://totp/OpenChamber%3Atest-host?')).toBe(true);
    expect(setup.otpauthUrl).toContain(`secret=${setup.secret}`);
    expect(totp.isEnabled()).toBe(false);
    expect(fs.existsSync(storeFile)).toBe(false);

    expect(totp.finishSetup(setup.setupId, '000000')).toBeNull();
    expect(totp.isEnabled()).toBe(false);

    const recoveryCodes = totp.finishSetup(setup.setupId, codeAt(setup.secret, clock.now()));
    expect(recoveryCodes).toHaveLength(10);
    expect(totp.isEnabled()).toBe(true);
  });

  it('rejects an expired setup', () => {
    const clock = createClock(1_700_000_000_000);
    const totp = createUiTotp({ storeFile: nextStoreFile(), now: clock.now });
    const setup = totp.beginSetup();
    clock.advance(11 * 60 * 1000);
    expect(totp.finishSetup(setup.setupId, codeAt(setup.secret, clock.now()))).toBeNull();
  });

  it('writes the store owner-only and keeps the secret and recovery codes out of plain sight', () => {
    const clock = createClock(1_700_000_000_000);
    const { setup, recoveryCodes, storeFile } = enable(clock);
    const raw = fs.readFileSync(storeFile, 'utf8');

    expect(fs.statSync(storeFile).mode & 0o777).toBe(0o600);
    for (const code of recoveryCodes) {
      expect(raw).not.toContain(code);
      expect(raw.toLowerCase()).not.toContain(code.replace('-', ''));
    }
    expect(JSON.parse(raw).secret).toBe(setup.secret);
  });

  it('accepts one step of drift either way and rejects two', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp, setup } = enable(clock);

    expect(totp.verify(codeAt(setup.secret, clock.now(), -2))).toBe(false);
    expect(totp.verify(codeAt(setup.secret, clock.now(), 2))).toBe(false);
    expect(totp.verify(codeAt(setup.secret, clock.now(), -1))).toBe(true);
    clock.advance(60_000);
    expect(totp.verify(codeAt(setup.secret, clock.now(), 1))).toBe(true);
  });

  it('refuses a code that was already used, and any older one', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp, setup } = enable(clock);
    const code = codeAt(setup.secret, clock.now());

    expect(totp.verify(code)).toBe(true);
    expect(totp.verify(code)).toBe(false);
    expect(totp.verify(codeAt(setup.secret, clock.now(), -1))).toBe(false);
  });

  it('remembers used codes across instances', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp, setup, storeFile } = enable(clock);
    const code = codeAt(setup.secret, clock.now());
    expect(totp.verify(code)).toBe(true);

    const restarted = createUiTotp({ storeFile, now: clock.now });
    expect(restarted.verify(code)).toBe(false);
  });

  it('accepts each recovery code once, in any case and spacing', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp, recoveryCodes } = enable(clock);
    const [first, second] = recoveryCodes;

    expect(first).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
    expect(totp.verify(first.toUpperCase().replace('-', ' '))).toBe(true);
    expect(totp.verify(first)).toBe(false);
    expect(totp.verify(second)).toBe(true);
    expect(totp.getStatus().recoveryCodesRemaining).toBe(8);
    expect(totp.verify('aaaaa-aaaaa')).toBe(false);
  });

  it('replaces every recovery code when regenerated', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp, recoveryCodes } = enable(clock);
    const fresh = totp.regenerateRecoveryCodes();

    expect(fresh).toHaveLength(10);
    expect(totp.verify(recoveryCodes[0])).toBe(false);
    expect(totp.verify(fresh[0])).toBe(true);
  });

  it('keeps the factor on and accepts nothing when the store is damaged', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp, setup, storeFile } = enable(clock);
    fs.writeFileSync(storeFile, '{not json');

    expect(totp.isEnabled()).toBe(true);
    expect(totp.verify(codeAt(setup.secret, clock.now()))).toBe(false);
  });

  it('turns off completely when disabled', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp, setup, storeFile } = enable(clock);
    totp.disable();

    expect(fs.existsSync(storeFile)).toBe(false);
    expect(totp.isEnabled()).toBe(false);
    expect(totp.verify(codeAt(setup.secret, clock.now()))).toBe(false);
  });

  it('rejects malformed input', () => {
    const clock = createClock(1_700_000_000_000);
    const { totp } = enable(clock);
    for (const candidate of ['', '12345', '1234567', 'abcdef', null, undefined, 123456]) {
      expect(totp.verify(candidate)).toBe(false);
    }
  });
});

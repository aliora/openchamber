import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-login-lockout-test-'));
process.env.OPENCHAMBER_DATA_DIR = dataDir;

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const { createLoginLockout, lockoutClientKey, parseLockoutSteps } = await import('./login-lockout.js');
const { createUiAuth } = await import('./ui-auth.js');
const { base32Decode, createUiTotp, generateHotp, timeStep } = await import('./ui-totp.js');

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const PASSWORD = 'secret';
const ADDRESS = '192.0.2.10';

let storeFile;
let current;
let counter = 0;
const now = () => current;

beforeEach(() => {
  counter += 1;
  storeFile = path.join(dataDir, `lockout-${counter}.json`);
  current = 1_700_000_000_000;
});

const createLockout = () => createLoginLockout({
  stepsMs: parseLockoutSteps('1,5,15,60'),
  maxAttempts: 3,
  storeFile,
  now,
});

const lockOnce = (lockout, key = ADDRESS) => {
  for (let index = 0; index < 3; index += 1) expect(lockout.charge(key).allowed).toBe(true);
  return lockout.check(key).retryAfter;
};

describe('login lockout', () => {
  it('locks on the third attempt and lengthens every further lock up to the last step', () => {
    const lockout = createLockout();
    const lengths = [];
    for (let index = 0; index < 5; index += 1) {
      const retryAfter = lockOnce(lockout);
      expect(lockout.charge(ADDRESS)).toMatchObject({ allowed: false, remaining: 0, retryAfter });
      lengths.push(retryAfter / 60);
      current += retryAfter * 1000;
      expect(lockout.check(ADDRESS)).toMatchObject({ allowed: true, remaining: 3 });
    }
    expect(lengths).toEqual([1, 5, 15, 60, 60]);
  });

  it('counts slow guesses too and forgets a client after a quiet day or a sign-in', () => {
    const lockout = createLockout();
    lockout.charge(ADDRESS);
    current += 6 * 60 * MINUTE;
    lockout.charge(ADDRESS);
    current += 6 * 60 * MINUTE;
    lockout.charge(ADDRESS);
    expect(lockout.check(ADDRESS).allowed).toBe(false);

    current += DAY;
    expect(lockOnce(lockout)).toBe(60);
    current += MINUTE;
    lockout.clear(ADDRESS);
    expect(lockOnce(lockout)).toBe(60);
  });

  it('locks one client, not everyone', () => {
    const lockout = createLockout();
    lockOnce(lockout);
    expect(lockout.check('192.0.2.11')).toMatchObject({ allowed: true, remaining: 3 });
  });

  it('keeps the lock and its level across a restart, in a private file without credentials', () => {
    lockOnce(createLockout());
    expect(createLockout().check(ADDRESS).allowed).toBe(false);
    current += MINUTE;
    expect(lockOnce(createLockout())).toBe(300);

    expect(fs.statSync(storeFile).mode & 0o777).toBe(0o600);
    const { clients } = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    expect(Object.keys(clients[ADDRESS]).sort()).toEqual(['failures', 'lastAttempt', 'level', 'lockedUntil']);
  });

  it('unlocks a running server when the entry is removed from the file', () => {
    const lockout = createLockout();
    lockOnce(lockout);
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, clients: {} }));
    expect(lockout.check(ADDRESS)).toMatchObject({ allowed: true, remaining: 3 });
  });

  it.each(['not json', '{}', 'null', '{"clients":{"192.0.2.10":{"failures":-5}}}'])(
    'still allows and limits sign-ins when the file is damaged: %s',
    (content) => {
      fs.writeFileSync(storeFile, content);
      const lockout = createLockout();
      expect(lockout.check(ADDRESS)).toMatchObject({ allowed: true, remaining: 3 });
      lockOnce(lockout);
      expect(lockout.check(ADDRESS).allowed).toBe(false);
    },
  );

  it('keeps a running lock when the file is damaged afterwards', () => {
    const lockout = createLockout();
    lockOnce(lockout);
    fs.writeFileSync(storeFile, 'not json');
    expect(lockout.check(ADDRESS).allowed).toBe(false);
  });

  it('keeps counting in memory when the file cannot be written', () => {
    fs.writeFileSync(path.join(dataDir, `blocked-${counter}`), '');
    storeFile = path.join(dataDir, `blocked-${counter}`, 'lockout.json');
    const lockout = createLockout();
    lockOnce(lockout);
    expect(lockout.check(ADDRESS).allowed).toBe(false);
  });

  it('does not hold a lock longer than its length when the clock moves back', () => {
    const lockout = createLockout();
    lockOnce(lockout);
    current -= 30 * DAY;
    expect(lockout.check(ADDRESS).allowed).toBe(true);
  });

  it('bounds the file and drops unlocked clients first', () => {
    const lockout = createLockout();
    lockOnce(lockout);
    const { clients } = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    for (let index = 0; index < 2100; index += 1) {
      clients[`client-${index}`] = { failures: 1, level: 0, lockedUntil: 0, lastAttempt: current + index };
    }
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, clients }));
    lockout.charge('192.0.2.11');
    expect(Object.keys(JSON.parse(fs.readFileSync(storeFile, 'utf8')).clients)).toHaveLength(2000);
    expect(lockout.check(ADDRESS).allowed).toBe(false);
  });

  it('treats an IPv6 /64 as one client and leaves IPv4 alone', () => {
    expect(lockoutClientKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(lockoutClientKey('2001:DB8:0:0:ffff:1:2:3')).toBe('2001:db8:0:0::/64');
    expect(lockoutClientKey('2001:db8:0:1::')).toBe('2001:db8:0:1::/64');
    expect(lockoutClientKey('::1')).toBe('0:0:0:0::/64');
    expect(lockoutClientKey(ADDRESS)).toBe(ADDRESS);
  });

  it('stays off without a valid list of minutes', () => {
    expect(parseLockoutSteps(undefined)).toBeNull();
    expect(parseLockoutSteps('1,x')).toBeNull();
    expect(parseLockoutSteps('0')).toBeNull();
    expect(parseLockoutSteps('1, 5')).toEqual([MINUTE, 5 * MINUTE]);
  });
});

const createResponse = () => {
  const res = { statusCode: 200, body: null, headers: {} };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = value; };
  res.getHeader = (name) => res.headers[name.toLowerCase()];
  return res;
};

const createAuth = async () => {
  const totp = createUiTotp({ storeFile: path.join(dataDir, `totp-${counter}.json`), now });
  const { setupId, secret } = totp.beginSetup();
  const codeNow = () => generateHotp(base32Decode(secret), timeStep(now()));
  const recoveryCodes = totp.finishSetup(setupId, codeNow());
  current += MINUTE;
  const auth = createUiAuth({
    password: PASSWORD,
    totpController: totp,
    loginLockoutController: createLockout(),
  });
  const call = async (handler, body) => {
    const res = createResponse();
    await auth[handler]({ method: 'POST', path: '/auth/session', ip: ADDRESS, headers: { host: 'localhost' }, body }, res);
    return res;
  };
  const login = (body) => call('handleSessionCreate', { password: PASSWORD, ...body });
  return { auth, call, login, codeNow, recoveryCodes };
};

describe('ui auth with the login lockout', () => {
  it('answers the third wrong try with the lock and refuses the right credentials after it', async () => {
    const { auth, login, codeNow } = await createAuth();
    expect((await login({ password: 'wrong', totpCode: '000000' })).body.attemptsRemaining).toBe(2);
    expect((await login({ totpCode: '000000' })).body).toMatchObject({ totpRequired: true, attemptsRemaining: 1 });

    const locking = await login({ totpCode: 'AAAAA-AAAAA' });
    expect(locking.statusCode).toBe(429);
    expect(locking.body.retryAfter).toBe(60);
    expect(locking.headers['retry-after']).toBe(60);

    expect((await login({ totpCode: codeNow() })).statusCode).toBe(429);
    current += MINUTE;
    expect((await login({ totpCode: codeNow() })).statusCode).toBe(200);
    auth.dispose();
  });

  it('charges nothing for the first answer that only asks for the code', async () => {
    const { auth, login, recoveryCodes } = await createAuth();
    for (let index = 0; index < 10; index += 1) {
      const res = await login({});
      expect(res.statusCode).toBe(401);
      expect(res.body).toEqual({ error: 'Invalid credentials', totpRequired: true });
    }
    expect((await login({ totpCode: recoveryCodes[0] })).statusCode).toBe(200);
    auth.dispose();
  });

  it('gives back the full budget only after a completed sign-in', async () => {
    const { auth, login, codeNow } = await createAuth();
    await login({ totpCode: '000000' });
    await login({ totpCode: '000000' });
    expect((await login({ totpCode: codeNow() })).statusCode).toBe(200);
    expect((await login({ totpCode: '000000' })).body.attemptsRemaining).toBe(2);
    auth.dispose();
  });

  it('evaluates at most three of many parallel attempts, passkeys included', async () => {
    const { auth, call, login, codeNow } = await createAuth();
    const guesses = Array.from({ length: 20 }, (_, index) => (
      index % 2 === 0
        ? login({ totpCode: '000000' })
        : call('handlePasskeyAuthenticationVerify', { response: { id: 'unknown' } })
    ));
    const right = login({ totpCode: codeNow() });
    const answers = await Promise.all([...guesses, right]);
    expect(answers.filter((res) => res.statusCode !== 429).length).toBeLessThanOrEqual(3);
    expect(answers.at(-1).statusCode).toBe(429);
    auth.dispose();
  });

  it('shares the budget with turning two-factor off', async () => {
    const { auth, call, codeNow } = await createAuth();
    for (let index = 0; index < 3; index += 1) await call('handleTotpDisable', { password: 'wrong', code: '000000' });
    expect((await call('handleTotpDisable', { password: PASSWORD, code: codeNow() })).statusCode).toBe(429);
    auth.dispose();
  });
});

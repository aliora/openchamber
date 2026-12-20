import { afterAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-ui-auth-totp-test-'));
process.env.OPENCHAMBER_DATA_DIR = dataDir;

afterAll(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const { createUiAuth } = await import('./ui-auth.js');
const { base32Decode, createUiTotp, generateHotp, timeStep } = await import('./ui-totp.js');

const PASSWORD = 'secret';
let fixtureCounter = 0;

const createResponse = () => {
  let statusCode = 200;
  let body = null;
  const headers = new Map();
  return {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
    type() {
      return this;
    },
    send(payload) {
      body = payload;
      return this;
    },
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    getHeader(name) {
      return headers.get(name.toLowerCase());
    },
  };
};

const cookieFrom = (res) => String(res.getHeader('set-cookie') || '').split(';', 1)[0];

const createFixture = ({ clientAuthController = null } = {}) => {
  fixtureCounter += 1;
  let current = 1_700_000_000_000 + fixtureCounter * 3_600_000;
  const clock = {
    now: () => current,
    advance: (ms) => {
      current += ms;
    },
  };
  const totp = createUiTotp({ storeFile: path.join(dataDir, `totp-${fixtureCounter}.json`), now: clock.now });
  const auth = createUiAuth({ password: PASSWORD, totpController: totp, clientAuthController });
  const ip = `192.0.2.${fixtureCounter}`;

  const call = async (handler, { body = {}, cookie, authorization } = {}) => {
    const headers = { host: '127.0.0.1', cookie, authorization };
    const req = { method: 'POST', path: '/auth/session', ip, headers, body };
    const res = createResponse();
    await auth[handler](req, res);
    return res;
  };

  const login = (body) => call('handleSessionCreate', { body: { password: PASSWORD, ...body } });

  const isAllowed = async (cookie) => {
    let allowed = false;
    const res = createResponse();
    await auth.requireAuth({ method: 'GET', path: '/api/config', ip, headers: { host: '127.0.0.1', cookie } }, res, () => {
      allowed = true;
    });
    return allowed;
  };

  let secret = null;
  const codeNow = (drift = 0) => generateHotp(base32Decode(secret), timeStep(clock.now()) + drift);

  const enableTotp = async (cookie) => {
    const setup = await call('handleTotpSetup', { body: { password: PASSWORD }, cookie });
    secret = setup.body.secret;
    const enabled = await call('handleTotpEnable', { body: { setupId: setup.body.setupId, code: codeNow() }, cookie });
    clock.advance(60_000);
    return { setup, enabled, cookie: cookieFrom(enabled), recoveryCodes: enabled.body.recoveryCodes };
  };

  const signInAndEnable = async () => {
    const first = await login();
    return enableTotp(cookieFrom(first));
  };

  return { auth, totp, clock, call, login, isAllowed, codeNow, enableTotp, signInAndEnable };
};

describe('ui auth with TOTP off', () => {
  it('signs in with the password alone and does not mention TOTP', async () => {
    const fixture = createFixture();
    const res = await fixture.login();

    expect(res.statusCode).toBe(200);
    expect(await fixture.isAllowed(cookieFrom(res))).toBe(true);

    const status = await fixture.call('handleSessionStatus');
    expect(status.statusCode).toBe(401);
    expect(status.body).toEqual({ authenticated: false, locked: true });

    const totpStatus = await fixture.call('handleTotpStatus');
    expect(totpStatus.body).toMatchObject({ available: true, enabled: false });
  });

  it('offers no TOTP management without a UI password', async () => {
    const auth = createUiAuth({});
    const res = createResponse();
    await auth.handleTotpStatus({ headers: {} }, res);
    expect(res.body).toMatchObject({ available: false, enabled: false });

    const setupRes = createResponse();
    await auth.handleTotpSetup({ headers: {}, body: { password: 'x' } }, setupRes);
    expect(setupRes.statusCode).toBe(400);
  });
});

describe('enabling TOTP', () => {
  it('needs the password to start and a valid first code to finish', async () => {
    const fixture = createFixture();
    const cookie = cookieFrom(await fixture.login());

    const wrongPassword = await fixture.call('handleTotpSetup', { body: { password: 'nope' }, cookie });
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongPassword.body).not.toHaveProperty('secret');

    const setup = await fixture.call('handleTotpSetup', { body: { password: PASSWORD }, cookie });
    expect(setup.statusCode).toBe(200);
    expect(setup.getHeader('cache-control')).toBe('no-store');

    const wrongCode = await fixture.call('handleTotpEnable', { body: { setupId: setup.body.setupId, code: '000000' }, cookie });
    expect(wrongCode.statusCode).toBe(401);
    expect(fixture.totp.isEnabled()).toBe(false);
  });

  it('keeps the enabling session and drops every session from before', async () => {
    const fixture = createFixture();
    const otherBrowser = cookieFrom(await fixture.login());
    const { enabled, cookie, recoveryCodes } = await fixture.signInAndEnable();

    expect(enabled.statusCode).toBe(200);
    expect(recoveryCodes).toHaveLength(10);
    expect(await fixture.isAllowed(cookie)).toBe(true);
    expect(await fixture.isAllowed(otherBrowser)).toBe(false);

    const status = await fixture.call('handleSessionStatus', { cookie: otherBrowser });
    expect(status.statusCode).toBe(401);
    expect(status.body).toMatchObject({ totp: true });
  });
});

describe('signing in with TOTP on', () => {
  it('asks for the code without checking the password or spending an attempt', async () => {
    const fixture = createFixture();
    await fixture.signInAndEnable();

    const responses = [];
    for (let index = 0; index < 12; index += 1) {
      responses.push(await fixture.call('handleSessionCreate', { body: { password: index % 2 ? PASSWORD : 'wrong' } }));
    }
    for (const res of responses) {
      expect(res.statusCode).toBe(401);
      expect(res.body).toEqual({ error: 'Invalid credentials', totpRequired: true });
      expect(cookieFrom(res)).toMatch(/=$/);
    }
  });

  it('gives the same answer for a wrong code and for a wrong password', async () => {
    const fixture = createFixture();
    await fixture.signInAndEnable();

    const wrongCode = await fixture.login({ totpCode: fixture.codeNow(-3) });
    const wrongPassword = await fixture.call('handleSessionCreate', { body: { password: 'wrong', totpCode: fixture.codeNow() } });

    expect(wrongCode.statusCode).toBe(401);
    expect(wrongPassword.statusCode).toBe(401);
    expect(wrongCode.body).toEqual(wrongPassword.body);
  });

  it('does not burn the code when the password was wrong', async () => {
    const fixture = createFixture();
    await fixture.signInAndEnable();
    const code = fixture.codeNow();

    await fixture.call('handleSessionCreate', { body: { password: 'wrong', totpCode: code } });
    const res = await fixture.login({ totpCode: code });
    expect(res.statusCode).toBe(200);
  });

  it('signs in with password and code, and refuses the same code twice', async () => {
    const fixture = createFixture();
    await fixture.signInAndEnable();
    const code = fixture.codeNow();

    const first = await fixture.login({ totpCode: code });
    expect(first.statusCode).toBe(200);
    expect(await fixture.isAllowed(cookieFrom(first))).toBe(true);

    const replay = await fixture.login({ totpCode: code });
    expect(replay.statusCode).toBe(401);
  });

  it('accepts a recovery code once', async () => {
    const fixture = createFixture();
    const { recoveryCodes } = await fixture.signInAndEnable();

    expect((await fixture.login({ totpCode: recoveryCodes[0] })).statusCode).toBe(200);
    expect((await fixture.login({ totpCode: recoveryCodes[0] })).statusCode).toBe(401);
  });

  it('counts wrong codes against the login rate limit', async () => {
    const fixture = createFixture();
    await fixture.signInAndEnable();

    const statuses = [];
    for (let index = 0; index < 12; index += 1) {
      statuses.push((await fixture.login({ totpCode: '000000' })).statusCode);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(401));
    expect(statuses.slice(10)).toEqual([429, 429]);

    const locked = await fixture.login({ totpCode: fixture.codeNow() });
    expect(locked.statusCode).toBe(429);
  });

  it('issues a device token only after both factors pass', async () => {
    const created = [];
    const fixture = createFixture({
      clientAuthController: {
        authenticateBearerToken: async () => null,
        createClient: async (input) => {
          created.push(input);
          return { token: 'oc_client_new', client: { id: 'device-new' } };
        },
      },
    });
    await fixture.signInAndEnable();

    const withoutCode = await fixture.login({ issueClientToken: true });
    expect(withoutCode.body).not.toHaveProperty('clientToken');
    expect(created).toHaveLength(0);

    const withCode = await fixture.login({ issueClientToken: true, totpCode: fixture.codeNow() });
    expect(withCode.body.clientToken).toBe('oc_client_new');
    expect(created).toHaveLength(1);
  });
});

describe('existing credentials with TOTP on', () => {
  it('keeps paired device tokens working', async () => {
    const fixture = createFixture({
      clientAuthController: {
        authenticateBearerToken: async (token) => (token === 'oc_client_paired' ? { ok: true, clientId: 'phone' } : null),
      },
    });
    await fixture.signInAndEnable();

    const req = { method: 'GET', path: '/api/config', headers: { authorization: 'Bearer oc_client_paired' } };
    let allowed = false;
    await fixture.auth.requireAuth(req, createResponse(), () => {
      allowed = true;
    });
    expect(allowed).toBe(true);

    const status = await fixture.call('handleSessionStatus', { authorization: 'Bearer oc_client_paired' });
    expect(status.body).toEqual({ authenticated: true, scope: 'client' });
  });
});

describe('managing TOTP once on', () => {
  it('turns off only with the password and a valid code', async () => {
    const fixture = createFixture();
    const { cookie } = await fixture.signInAndEnable();

    const noCode = await fixture.call('handleTotpDisable', { body: { password: PASSWORD }, cookie });
    expect(noCode.statusCode).toBe(401);
    const wrongPassword = await fixture.call('handleTotpDisable', { body: { password: 'wrong', code: fixture.codeNow() }, cookie });
    expect(wrongPassword.statusCode).toBe(401);
    expect(fixture.totp.isEnabled()).toBe(true);

    const disabled = await fixture.call('handleTotpDisable', { body: { password: PASSWORD, code: fixture.codeNow() }, cookie });
    expect(disabled.body).toEqual({ enabled: false });
    expect((await fixture.login()).statusCode).toBe(200);
  });

  it('replaces recovery codes only with the password and a valid code', async () => {
    const fixture = createFixture();
    const { cookie, recoveryCodes } = await fixture.signInAndEnable();

    const refused = await fixture.call('handleTotpRecoveryCodes', { body: { password: PASSWORD, code: '000000' }, cookie });
    expect(refused.statusCode).toBe(401);

    const fresh = await fixture.call('handleTotpRecoveryCodes', { body: { password: PASSWORD, code: fixture.codeNow() }, cookie });
    expect(fresh.body.recoveryCodes).toHaveLength(10);
    fixture.clock.advance(30_000);
    expect((await fixture.login({ totpCode: recoveryCodes[1] })).statusCode).toBe(401);
    expect((await fixture.login({ totpCode: fresh.body.recoveryCodes[0] })).statusCode).toBe(200);
  });

  it('refuses a second setup while on', async () => {
    const fixture = createFixture();
    const { cookie } = await fixture.signInAndEnable();
    const res = await fixture.call('handleTotpSetup', { body: { password: PASSWORD }, cookie });
    expect(res.statusCode).toBe(409);
  });
});

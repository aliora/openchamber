import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const OPENCHAMBER_DATA_DIR = process.env.OPENCHAMBER_DATA_DIR
  ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
  : path.join(os.homedir(), '.config', 'openchamber');
export const TOTP_STORE_FILE = path.join(OPENCHAMBER_DATA_DIR, 'ui-totp.json');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const SECRET_BYTES = 20;
const PERIOD_SECONDS = 30;
const DIGITS = 6;
// One step either side absorbs phone clock drift and a code typed near the boundary.
const ALLOWED_STEP_DRIFT = 1;
const SETUP_TTL_MS = 10 * 60 * 1000;
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_LENGTH = 10;

const TOTP_CODE_PATTERN = /^\d{6}$/;
const RECOVERY_CODE_PATTERN = /^[A-Z2-7]{10}$/;

export const base32Encode = (buffer) => {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
};

export const base32Decode = (text) => {
  const clean = String(text || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error('Invalid base32 secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
};

export const generateHotp = (secret, counter, digits = DIGITS) => {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', secret).update(message).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
};

export const timeStep = (nowMs) => Math.floor(nowMs / 1000 / PERIOD_SECONDS);

export const buildOtpauthUrl = ({ secret, issuer, account }) => {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(DIGITS),
    period: String(PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
};

const sha256 = (value) => crypto.createHash('sha256').update(value).digest();

const normalizeCode = (candidate) => (typeof candidate === 'string' ? candidate.toUpperCase().replace(/[\s-]/g, '') : '');

const formatRecoveryCode = (raw) => `${raw.slice(0, 5)}-${raw.slice(5)}`.toLowerCase();

const generateRecoveryCodes = () => Array.from({ length: RECOVERY_CODE_COUNT }, () => (
  base32Encode(crypto.randomBytes(8)).slice(0, RECOVERY_CODE_LENGTH)
));

// All candidates are compared so the response time does not reveal which one matched.
const matchTotpStep = (secret, code, step) => {
  const expected = Buffer.from(code);
  let matched = null;
  for (let drift = -ALLOWED_STEP_DRIFT; drift <= ALLOWED_STEP_DRIFT; drift += 1) {
    const candidate = Buffer.from(generateHotp(secret, step + drift));
    if (crypto.timingSafeEqual(candidate, expected) && matched === null) {
      matched = step + drift;
    }
  }
  return matched;
};

const matchRecoveryCode = (records, code) => {
  const digest = sha256(code);
  let matchedIndex = -1;
  records.forEach((record, index) => {
    const stored = Buffer.from(String(record?.hash || ''), 'hex');
    const equal = stored.length === digest.length && crypto.timingSafeEqual(stored, digest);
    if (equal && !record.usedAt && matchedIndex === -1) matchedIndex = index;
  });
  return matchedIndex;
};

const hashRecoveryCodes = (codes) => codes.map((code) => ({ hash: sha256(code).toString('hex'), usedAt: null }));

const UNREADABLE_STORE = Object.freeze({ unreadable: true, secret: '', recoveryCodes: [] });

const isValidStore = (store) => Boolean(
  store
  && typeof store === 'object'
  && typeof store.secret === 'string'
  && store.secret.length > 0
  && Array.isArray(store.recoveryCodes),
);

/**
 * Time-based one-time codes (RFC 6238) as a second sign-in factor.
 *
 * The store is re-read on every call so a change made by the CLI applies to a
 * running server. Verification is synchronous: the read-check-write of
 * `lastUsedStep` cannot interleave with a concurrent request for the same code.
 */
export const createUiTotp = ({
  storeFile = TOTP_STORE_FILE,
  now = () => Date.now(),
  issuer = 'OpenChamber',
} = {}) => {
  const pendingSetups = new Map();

  // A store that exists but cannot be read keeps the second factor on and
  // accepts no code: a damaged file must not quietly fall back to password-only.
  const readStore = () => {
    let raw;
    try {
      raw = fs.readFileSync(storeFile, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      return UNREADABLE_STORE;
    }
    try {
      const store = JSON.parse(raw);
      return isValidStore(store) ? store : UNREADABLE_STORE;
    } catch {
      return UNREADABLE_STORE;
    }
  };

  const writeStore = (store) => {
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    const tempFile = `${storeFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tempFile, JSON.stringify(store, null, 2), { mode: 0o600 });
    fs.renameSync(tempFile, storeFile);
    fs.chmodSync(storeFile, 0o600);
  };

  const sweepPendingSetups = () => {
    const current = now();
    for (const [id, setup] of pendingSetups.entries()) {
      if (setup.expiresAt <= current) pendingSetups.delete(id);
    }
  };

  // Checked on every authenticated request, so only the file's presence: an unreadable store still counts as on.
  const isEnabled = () => fs.existsSync(storeFile);

  const getStatus = () => {
    const store = readStore();
    if (!store) return { enabled: false, enabledAt: null, recoveryCodesRemaining: 0 };
    if (store.unreadable) return { enabled: true, enabledAt: null, recoveryCodesRemaining: 0, unreadable: true };
    return {
      enabled: true,
      enabledAt: store.enabledAt || null,
      recoveryCodesRemaining: store.recoveryCodes.filter((record) => !record.usedAt).length,
    };
  };

  const beginSetup = ({ account = os.hostname() } = {}) => {
    sweepPendingSetups();
    pendingSetups.clear();
    const secret = base32Encode(crypto.randomBytes(SECRET_BYTES));
    const setupId = crypto.randomBytes(16).toString('base64url');
    pendingSetups.set(setupId, { secret, expiresAt: now() + SETUP_TTL_MS });
    return { setupId, secret, otpauthUrl: buildOtpauthUrl({ secret, issuer, account }) };
  };

  /** @returns {string[] | null} plain recovery codes, shown once; null when the code or setup is not valid */
  const finishSetup = (setupId, code) => {
    sweepPendingSetups();
    const setup = typeof setupId === 'string' ? pendingSetups.get(setupId) : undefined;
    const normalized = normalizeCode(code);
    if (!setup || !TOTP_CODE_PATTERN.test(normalized)) return null;
    const matchedStep = matchTotpStep(base32Decode(setup.secret), normalized, timeStep(now()));
    if (matchedStep === null) return null;
    pendingSetups.delete(setupId);
    const recoveryCodes = generateRecoveryCodes();
    writeStore({
      version: 1,
      secret: setup.secret,
      enabledAt: new Date(now()).toISOString(),
      lastUsedStep: matchedStep,
      recoveryCodes: hashRecoveryCodes(recoveryCodes),
    });
    return recoveryCodes.map(formatRecoveryCode);
  };

  /**
   * Accepts the current authenticator code or an unused recovery code; either is consumed on success.
   * With `commit: false` nothing is written, so a sign-in whose password was wrong does the same work
   * without burning the code.
   */
  const verify = (code, { commit = true } = {}) => {
    const store = readStore();
    if (!store || store.unreadable) return false;
    const normalized = normalizeCode(code);

    if (TOTP_CODE_PATTERN.test(normalized)) {
      const matchedStep = matchTotpStep(base32Decode(store.secret), normalized, timeStep(now()));
      const lastUsedStep = Number.isInteger(store.lastUsedStep) ? store.lastUsedStep : -1;
      if (matchedStep === null || matchedStep <= lastUsedStep) return false;
      if (commit) writeStore({ ...store, lastUsedStep: matchedStep });
      return true;
    }

    if (RECOVERY_CODE_PATTERN.test(normalized)) {
      const index = matchRecoveryCode(store.recoveryCodes, normalized);
      if (index === -1) return false;
      if (!commit) return true;
      const recoveryCodes = store.recoveryCodes.map((record, position) => (
        position === index ? { ...record, usedAt: new Date(now()).toISOString() } : record
      ));
      writeStore({ ...store, recoveryCodes });
      return true;
    }

    return false;
  };

  const regenerateRecoveryCodes = () => {
    const store = readStore();
    if (!store || store.unreadable) return null;
    const recoveryCodes = generateRecoveryCodes();
    writeStore({ ...store, recoveryCodes: hashRecoveryCodes(recoveryCodes) });
    return recoveryCodes.map(formatRecoveryCode);
  };

  const disable = () => {
    pendingSetups.clear();
    fs.rmSync(storeFile, { force: true });
  };

  return {
    isEnabled,
    getStatus,
    beginSetup,
    finishSetup,
    verify,
    regenerateRecoveryCodes,
    disable,
  };
};

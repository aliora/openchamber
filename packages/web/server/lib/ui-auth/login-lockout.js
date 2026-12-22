import crypto from 'crypto';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

const OPENCHAMBER_DATA_DIR = process.env.OPENCHAMBER_DATA_DIR
  ? path.resolve(process.env.OPENCHAMBER_DATA_DIR)
  : path.join(os.homedir(), '.config', 'openchamber');
export const LOGIN_LOCKOUT_STORE_FILE = path.join(OPENCHAMBER_DATA_DIR, 'ui-login-lockout.json');

const MINUTE_MS = 60 * 1000;
const QUIET_RESET_MS = 24 * 60 * MINUTE_MS;
const MAX_TRACKED_CLIENTS = 2000;

/** Lock lengths from a comma-separated list of minutes; null (lockout off) when unset or not all positive numbers. */
export const parseLockoutSteps = (raw) => {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const minutes = text.split(',').map(Number);
  if (!minutes.every((value) => Number.isFinite(value) && value > 0)) {
    console.warn('[LoginLockout] Ignoring invalid OPENCHAMBER_LOGIN_LOCKOUT_MINUTES');
    return null;
  }
  return minutes.map((value) => Math.round(value * MINUTE_MS));
};

/** One IPv6 customer holds at least a /64, so each of its addresses must not get a budget of its own. */
export const lockoutClientKey = (address) => {
  if (!net.isIPv6(address)) return address;
  const [head, tail] = address.split('%', 1)[0].toLowerCase().split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const tailGroups = tail ? tail.split(':') : [];
    while (groups.length + tailGroups.length < 8) groups.push('0');
    groups.push(...tailGroups);
  }
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
};

const isCount = (value) => Number.isInteger(value) && value >= 0;

const isValidRecord = (record) => (
  isCount(record?.failures) && isCount(record.level) && isCount(record.lockedUntil) && isCount(record.lastAttempt)
);

/**
 * Router-style login lockout: `maxAttempts` wrong tries in a row lock one client,
 * and each further lock lasts longer.
 *
 * Everything is synchronous and an attempt is charged before it is checked, so
 * parallel requests cannot share one attempt. The file is re-read on every call,
 * so removing an entry from it unlocks a running server.
 */
export const createLoginLockout = ({
  stepsMs,
  maxAttempts,
  storeFile = LOGIN_LOCKOUT_STORE_FILE,
  now = () => Date.now(),
}) => {
  const longestStepMs = Math.max(...stepsMs);
  // Used while the file is damaged or cannot be written: attempts stay counted
  // and a broken file neither locks everyone out nor lifts the limit.
  let lastKnown = new Map();
  let isFileCurrent = true;

  const readRecords = () => {
    if (!isFileCurrent) return lastKnown;
    try {
      const clients = Object.entries(JSON.parse(fs.readFileSync(storeFile, 'utf8')).clients);
      if (!clients.every(([, record]) => isValidRecord(record))) throw new Error('invalid record');
      lastKnown = new Map(clients);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        lastKnown = new Map();
      } else {
        console.warn('[LoginLockout] Store is unreadable, using the last known state');
      }
    }
    return lastKnown;
  };

  const isLocked = (record, current) => (
    // A lock longer than any step means the clock moved back; it must not hold for that long.
    record.lockedUntil > current && record.lockedUntil <= current + longestStepMs
  );

  const writeRecords = (records) => {
    const current = now();
    const kept = [...records]
      .filter(([, record]) => isLocked(record, current) || current - record.lastAttempt < QUIET_RESET_MS)
      .sort(([, a], [, b]) => (
        Number(isLocked(b, current)) - Number(isLocked(a, current)) || b.lastAttempt - a.lastAttempt
      ))
      .slice(0, MAX_TRACKED_CLIENTS);
    lastKnown = new Map(kept);
    const tempFile = `${storeFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.mkdirSync(path.dirname(storeFile), { recursive: true });
      fs.writeFileSync(tempFile, JSON.stringify({ version: 1, clients: Object.fromEntries(kept) }), { mode: 0o600 });
      fs.renameSync(tempFile, storeFile);
      isFileCurrent = true;
    } catch (error) {
      isFileCurrent = false;
      console.error('[LoginLockout] Failed to save, keeping the state in memory', { error: error.message });
      try {
        fs.rmSync(tempFile, { force: true });
      } catch {
        // The folder that refused the write can refuse this too; the sign-in must still get its answer.
      }
    }
  };

  const readRecord = (records, key) => {
    const record = records.get(key);
    if (!record || (!isLocked(record, now()) && now() - record.lastAttempt >= QUIET_RESET_MS)) {
      return { failures: 0, level: 0, lockedUntil: 0, lastAttempt: 0 };
    }
    return record;
  };

  const describe = (record) => {
    const current = now();
    const locked = isLocked(record, current);
    return {
      allowed: !locked,
      limit: maxAttempts,
      remaining: locked ? 0 : maxAttempts - record.failures,
      reset: Math.ceil((locked ? record.lockedUntil : current + QUIET_RESET_MS) / 1000),
      ...(locked ? { retryAfter: Math.ceil((record.lockedUntil - current) / 1000) } : {}),
    };
  };

  const check = (key) => describe(readRecord(readRecords(), key));

  /** Counts one attempt up front; `clear` takes it back once the sign-in succeeds. */
  const charge = (key) => {
    const records = readRecords();
    const record = readRecord(records, key);
    const before = describe(record);
    if (!before.allowed) return before;

    const current = now();
    const failures = record.failures + 1;
    const next = failures < maxAttempts
      ? { ...record, failures, lastAttempt: current }
      : {
        failures: 0,
        level: record.level + 1,
        lockedUntil: current + stepsMs[Math.min(record.level, stepsMs.length - 1)],
        lastAttempt: current,
      };
    writeRecords(new Map(records).set(key, next));
    return { ...before, remaining: describe(next).remaining };
  };

  const clear = (key) => {
    const records = new Map(readRecords());
    if (records.delete(key)) writeRecords(records);
  };

  return { check, charge, clear };
};

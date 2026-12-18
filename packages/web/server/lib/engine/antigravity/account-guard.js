import fs from 'node:fs';
import path from 'node:path';
import { AccountError } from '../accounts.js';

// A named Antigravity account is only used when agy's own log shows that the
// run kept its token in the account's directory (see `agyAccountLaunch`).
// agy names its logs by the second and several runs may share one file, so a
// run is judged by what was written to the log directory after it started.

const FILE_TOKEN_STORAGE = /Using file-based token storage because/;
const KEYCHAIN_SIGN_IN = /authenticated via keyring/;

export const SHARED_SIGN_IN = 'This agy version keeps the sign-in of a named Antigravity account in the shared macOS Keychain, '
  + "so named Antigravity accounts are turned off to keep accounts apart. Use This computer's account.";

export const sharedSignInError = () => new AccountError(SHARED_SIGN_IN, 409);

/** Size of every log of the account, taken before an agy run starts. */
export const agyLogSizes = (home) => {
  const directory = path.join(home, 'log');
  try {
    return new Map(fs.readdirSync(directory).map((name) => [name, fs.statSync(path.join(directory, name)).size]));
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }
};

const loggedSince = (home, sizes) => {
  const directory = path.join(home, 'log');
  return [...agyLogSizes(home)]
    .filter(([name, size]) => size > (sizes.get(name) ?? 0))
    .map(([name]) => fs.readFileSync(path.join(directory, name)).subarray(sizes.get(name) ?? 0).toString('utf8'))
    .join('\n');
};

// A Keychain sign-in in the same run outweighs any file-storage line.
const loggedStorage = (home, sizes) => {
  const log = loggedSince(home, sizes);
  if (KEYCHAIN_SIGN_IN.test(log)) return 'keychain';
  return FILE_TOKEN_STORAGE.test(log) ? 'file' : null;
};

/** Whether an agy run that started when the logs had `sizes` kept its token in the account's directory. */
export const agyKeepsAccountApart = (home, sizes) => loggedStorage(home, sizes) === 'file';

/**
 * Waits until a running agy logs that it keeps the token in the account's
 * directory. agy logs it while starting, before it reads a prompt. A Keychain
 * sign-in refuses at once; a file-storage line is only accepted once no Keychain
 * sign-in followed within `settleMs`. agy 1.5.17 logs either line 0.2-0.5 s after
 * it starts, never both.
 */
export const waitUntilAgyKeepsAccountApart = (home, sizes, { child, timeoutMs = 10000, intervalMs = 100, settleMs = 500 } = {}) => new Promise((resolve) => {
  const deadline = Date.now() + timeoutMs;
  let fileSince = null;
  const check = () => {
    let storage;
    try {
      storage = loggedStorage(home, sizes);
    } catch {
      return resolve(false);
    }
    if (storage === 'keychain') return resolve(false);
    if (storage === 'file') fileSince ??= Date.now();
    if (fileSince !== null && Date.now() - fileSince >= settleMs) return resolve(true);
    if (child.exitCode !== null || child.signalCode !== null) return resolve(storage === 'file');
    if (Date.now() >= deadline) return resolve(false);
    setTimeout(check, intervalMs);
  };
  check();
});

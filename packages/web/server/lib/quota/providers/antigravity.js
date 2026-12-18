import { getAgyAuthStatus } from '../../engine/antigravity/adapter.js';
import { runAgy } from '../../engine/antigravity/platform.js';
import { asObject, buildResult, toNumber, toTimestamp, toUsageWindow } from '../utils/index.js';

export const providerId = 'antigravity';
export const providerName = 'Antigravity';

const CACHE_MS = 60_000;
const COMMAND_TIMEOUT_MS = 20_000;
const WINDOW_SECONDS = { weekly: 7 * 24 * 3600, '5h': 5 * 3600 };

const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const readCommandData = async (run, command, env) => {
  const { exitCode, stdout, error } = await run(['-p', `/${command}`, '--output-format', 'json'], { timeoutMs: COMMAND_TIMEOUT_MS, env });
  if (error || exitCode !== 0) return null;
  const output = asObject(parseJson(stdout));
  return output?.command?.name === command ? asObject(output.command.data) : null;
};

const toBucketWindow = (bucket) => {
  const remaining = toNumber(bucket?.remaining_fraction);
  if (remaining === null) return null;
  return toUsageWindow({
    usedPercent: Math.min(100, Math.max(0, (1 - remaining) * 100)),
    windowSeconds: WINDOW_SECONDS[bucket.window] ?? null,
    resetAt: toTimestamp(bucket.reset_time),
  });
};

const toWindows = (usage, credits) => {
  const windows = {};
  for (const group of usage.groups) {
    for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
      const window = toBucketWindow(bucket);
      if (window) windows[`${group.name} · ${bucket.window}`] = window;
    }
  }
  const balance = toNumber(credits?.remaining_credits);
  if (balance !== null) {
    windows.credits_balance = toUsageWindow({ usedPercent: null, windowSeconds: null, resetAt: null, valueLabel: String(balance) });
  }
  return windows;
};

const failure = (configured, error) => buildResult({ providerId, providerName, ok: false, configured, error });

export const createAntigravityQuota = ({ run = runAgy, authStatus = getAgyAuthStatus, now = Date.now } = {}) => {
  const auth = new Map();
  const cached = new Map();

  const isConfigured = async ({ accountId = 'default', env } = {}) => {
    const known = auth.get(accountId);
    if (known && now() - known.at < CACHE_MS) return known.loggedIn;
    const status = await authStatus({ run, env });
    auth.set(accountId, { at: now(), loggedIn: Boolean(status?.loggedIn) });
    return auth.get(accountId).loggedIn;
  };

  const fetchQuota = async (scope = {}) => {
    const accountId = scope.accountId ?? 'default';
    const known = cached.get(accountId);
    if (known && now() - known.at < CACHE_MS) return known.result;
    if (!(await isConfigured(scope))) return failure(false, 'Not configured');

    const [usage, credits] = await Promise.all([readCommandData(run, 'usage', scope.env), readCommandData(run, 'credits', scope.env)]);
    if (!Array.isArray(usage?.groups)) return failure(true, 'agy did not report its usage. Run /usage in agy to check the account.');

    const result = buildResult({ providerId, providerName, ok: true, configured: true, usage: { windows: toWindows(usage, credits) } });
    cached.set(accountId, { at: now(), result });
    return result;
  };

  return { isConfigured, fetchQuota };
};

const quota = createAntigravityQuota();

export const isConfigured = quota.isConfigured;
export const fetchQuota = quota.fetchQuota;

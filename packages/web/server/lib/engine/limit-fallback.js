import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { isQuotaLimitError } from './quota-limit.js';

// Moves an engine session to the next account or engine in the user's order
// when a usage limit stops it, and back once the first one resets. The order
// and the switches live in the `limitFallback` setting (Settings → Engines →
// When a limit is reached); the session record keeps what happened under
// `metadata.openchamber.limitFallback`, so the chat shows it after a reload.

export const CONTINUE_PROMPT = 'Kaldığın yerden devam et.';

const ENGINES = ['claude', 'codex', 'antigravity'];
const RETURN_RETRY_MS = 60_000;
const MAX_TIMER_MS = 2_147_483_647;

// A provider being overloaded or a short throttle says nothing about the
// account: switching on it would burn the order on a passing hiccup.
const TRANSIENT = /\boverloaded\b|\b5\d\d\b/i;
const ACCOUNT_LIMIT = /usage[ _-]?limit|\bquota\b|hit your (?:[\w-]+ )?limit|\bexhausted\b|limit (?:reached|exceeded)|resets? (?:at|in|\d)/i;

/** Whether a failed turn's message reads as an account's usage limit, not a passing throttle. */
export const isAccountLimitError = (message) => Boolean(message)
  && isQuotaLimitError(message)
  && ACCOUNT_LIMIT.test(message)
  && !TRANSIENT.test(message);

const entrySchema = z.object({
  engine: z.enum(ENGINES),
  accountId: z.string().trim().min(1).max(80),
  model: z.string().trim().min(1).max(200).optional().catch(undefined),
});

const settingsSchema = z.object({
  enabled: z.boolean().catch(false),
  scope: z.enum(['all', 'vega']).catch('all'),
  order: z.array(z.unknown()).catch([]).transform((items) => {
    const seen = new Set();
    return items.flatMap((item) => {
      const entry = entrySchema.safeParse(item);
      if (!entry.success) return [];
      const key = `${entry.data.engine}:${entry.data.accountId}`;
      if (seen.has(key)) return [];
      seen.add(key);
      return [entry.data];
    });
  }),
  returnOnReset: z.boolean().catch(true),
  notify: z.boolean().catch(true),
});

export const DISABLED_LIMIT_FALLBACK = Object.freeze({ enabled: false, scope: 'all', order: [], returnOnReset: true, notify: true });

/** The `limitFallback` setting with every field checked; anything unreadable is off. */
export const parseLimitFallbackSettings = (value) => {
  const parsed = settingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : DISABLED_LIMIT_FALLBACK;
};

const ENGINE_NAMES = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
const placeName = (place) => `${ENGINE_NAMES[place.engine] ?? place.engine} ${place.label}`;
const clock = (at) => new Date(at).toTimeString().slice(0, 5);

/** The desktop notification for a switch, a stop or a return; the chat line itself is translated in the UI. */
export const describeLimitFallback = ({ kind, session, from, to, resetAt }) => {
  const title = session?.title ? `${session.title}: ` : '';
  if (kind === 'switched') {
    return { title: `${title}${placeName(from)} hit its limit`, body: `Continuing on ${placeName(to)}. ${placeName(from)} resets at ${clock(resetAt)}.` };
  }
  if (kind === 'exhausted') {
    return { title: `${title}every account in the limit order is out`, body: `Stopped. The first one resets at ${clock(resetAt)}.` };
  }
  return { title: `${title}back on ${placeName(to)}`, body: `${placeName(to)} reset, so the session left ${placeName(from)}.` };
};

const keyOf = ({ engine, accountId }) => `${engine}:${accountId ?? 'default'}`;

export const readLimitFallbackState = (session) => session?.metadata?.openchamber?.limitFallback ?? null;

const withState = (metadata, state) => ({
  ...(metadata ?? {}),
  openchamber: { ...(metadata?.openchamber ?? {}), limitFallback: state },
});

const readMarks = (file) => {
  try {
    const parsed = z.record(z.string(), z.number()).safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
    return new Map(parsed.success ? Object.entries(parsed.data) : []);
  } catch {
    return new Map();
  }
};

/**
 * The order to try after `current`: the entries behind it first, then the
 * ones before it, never `current` itself.
 */
export const rotateOrder = (order, current) => {
  const index = order.findIndex((entry) => keyOf(entry) === keyOf(current));
  if (index === -1) return order;
  return [...order.slice(index + 1), ...order.slice(0, index)];
};

/**
 * @param {object} options
 * @param {() => Promise<object|null>} options.readSettings
 * @param {{ getSession: Function, updateSession: Function, listSessions: Function }} options.store
 * @param {(session: object, entry: object) => Promise<object>} options.moveSession puts the idle session on the entry's
 *   engine, account and model; throws when it cannot (signed out, no such model). Never raises the permission mode.
 * @param {(session: object, text: string) => Promise<void>} options.resumeSession
 * @param {(sessionId: string, metadata: object) => void} options.announce
 * @param {(session: object, message: string) => Promise<{ resetAt: number }>} options.resolveReset
 * @param {(sessionId: string) => boolean} options.isTurnActive
 * @param {(payload: { title: string, body: string }) => void} [options.notify]
 * @param {string} [options.marksFile] where the accounts' limit marks survive a restart
 */
export const createLimitFallback = ({
  readSettings,
  store,
  moveSession,
  resumeSession,
  announce,
  resolveReset,
  isTurnActive,
  notify = () => {},
  marksFile = null,
  logger = console,
  now = Date.now,
  timers = { setTimeout, clearTimeout },
}) => {
  const marks = marksFile ? readMarks(marksFile) : new Map();
  const returns = new Map();

  const saveMarks = () => {
    if (!marksFile) return;
    try {
      fs.mkdirSync(path.dirname(marksFile), { recursive: true, mode: 0o700 });
      const temporary = `${marksFile}.${crypto.randomUUID()}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(marks)), { mode: 0o600 });
      fs.renameSync(temporary, marksFile);
    } catch (error) {
      logger.warn('[engine] Could not save the accounts\' limit marks:', error?.message ?? error);
    }
  };

  const markedUntil = (entry) => {
    const until = marks.get(keyOf(entry));
    return until !== undefined && until > now() ? until : null;
  };

  const mark = (entry, resetAt) => {
    marks.set(keyOf(entry), resetAt);
    for (const [key, until] of marks) if (until <= now()) marks.delete(key);
    saveMarks();
  };

  const config = async () => parseLimitFallbackSettings((await readSettings())?.limitFallback);

  const write = async (sessionId, patch) => {
    const session = await store.getSession(sessionId);
    if (!session) return null;
    const next = { origin: null, returnAt: null, last: null, ...readLimitFallbackState(session), ...patch };
    const metadata = withState(session.metadata, next);
    await store.updateSession(sessionId, { metadata });
    announce(sessionId, metadata);
    return next;
  };

  const placeOf = (session) => ({
    engine: session.engine,
    accountId: session.accountId ?? 'default',
    label: session.accountLabel || 'Default',
    model: session.model ?? null,
  });

  const cancelReturn = (sessionId) => {
    const handle = returns.get(sessionId);
    if (handle === undefined) return;
    timers.clearTimeout(handle);
    returns.delete(sessionId);
  };

  const armReturn = (sessionId, at) => {
    cancelReturn(sessionId);
    const delay = Math.max(0, at - now());
    const handle = timers.setTimeout(() => {
      returns.delete(sessionId);
      if (delay > MAX_TIMER_MS) armReturn(sessionId, at);
      else void returnToOrigin(sessionId);
    }, Math.min(delay, MAX_TIMER_MS));
    handle?.unref?.();
    returns.set(sessionId, handle);
  };

  // One decision at a time: sessions on one account fail together, and the
  // second must see the mark the first one left instead of trying it again.
  let queue = Promise.resolve();
  const serial = (task) => {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  };

  const handleLimitNow = async (sessionId, error, isVegaSession) => {
    if (!isAccountLimitError(error?.message)) return { action: 'none' };
    const settings = await config();
    if (!settings.enabled || settings.order.length === 0) return { action: 'none' };
    const session = await store.getSession(sessionId);
    if (!session || !ENGINES.includes(session.engine)) return { action: 'none' };
    if (settings.scope === 'vega' && !isVegaSession(session)) return { action: 'none' };

    const from = placeOf(session);
    const { resetAt } = await resolveReset(session, error.message);
    mark(from, resetAt);
    const origin = readLimitFallbackState(session)?.origin ?? { ...from, permissionMode: session.permissionMode ?? null };

    for (const entry of rotateOrder(settings.order, from)) {
      if (markedUntil(entry) !== null) continue;
      let moved;
      try {
        moved = await moveSession(session, entry);
      } catch (moveError) {
        logger.warn(`[engine] Limit fallback skipped ${keyOf(entry)}:`, moveError?.message ?? moveError);
        continue;
      }
      const to = placeOf(moved);
      const returnAt = settings.returnOnReset ? (markedUntil(origin) ?? now()) : null;
      await write(sessionId, {
        origin,
        returnAt,
        last: { kind: 'switched', at: now(), from, to, resetAt },
      });
      cancelReturn(sessionId);
      if (returnAt !== null) armReturn(sessionId, returnAt);
      if (settings.notify) notify({ kind: 'switched', session: moved, from, to, resetAt });
      // Vega's own text sessions are driven by a caller that retries the turn itself.
      if (!moved.noTools) {
        void resumeSession(moved, CONTINUE_PROMPT).catch((resumeError) => {
          logger.warn(`[engine] Session ${sessionId} switched after a limit but did not continue:`, resumeError?.message ?? resumeError);
        });
      }
      return { action: 'switched', to };
    }

    const resets = settings.order.map(markedUntil).filter((value) => value !== null);
    const nextReset = resets.length > 0 ? Math.min(...resets) : resetAt;
    await write(sessionId, { last: { kind: 'exhausted', at: now(), from, resetAt: nextReset } });
    if (settings.notify) notify({ kind: 'exhausted', session, from, resetAt: nextReset });
    return { action: 'exhausted', resetAt: nextReset };
  };

  /**
   * A failed turn: when it is an account limit and the setting covers the
   * session, marks the account and moves the session to the next entry that
   * is not marked and can take it, then continues the turn there. With every
   * entry marked the session stops and says when the first one resets.
   */
  const handleLimit = (sessionId, error, { isVegaSession = () => false } = {}) => serial(() => handleLimitNow(sessionId, error, isVegaSession));

  const returnToOrigin = (sessionId) => serial(async () => {
    const session = await store.getSession(sessionId);
    const state = readLimitFallbackState(session);
    if (!session || !state?.origin || state.returnAt === null) return;
    const settings = await config();
    if (!settings.enabled || !settings.returnOnReset) {
      await write(sessionId, { origin: null, returnAt: null });
      return;
    }
    const stillMarked = markedUntil(state.origin);
    if (stillMarked !== null) {
      await write(sessionId, { returnAt: stillMarked });
      armReturn(sessionId, stillMarked);
      return;
    }
    if (isTurnActive(sessionId)) {
      armReturn(sessionId, now() + RETURN_RETRY_MS);
      return;
    }
    const from = placeOf(session);
    if (keyOf(from) === keyOf(state.origin)) {
      await write(sessionId, { origin: null, returnAt: null });
      return;
    }
    try {
      const moved = await moveSession(session, { engine: state.origin.engine, accountId: state.origin.accountId, model: state.origin.model ?? undefined });
      await write(sessionId, { origin: null, returnAt: null, last: { kind: 'returned', at: now(), from, to: placeOf(moved) } });
      if (settings.notify) notify({ kind: 'returned', session: moved, from, to: placeOf(moved) });
    } catch (error) {
      logger.warn(`[engine] Session ${sessionId} could not return after the limit reset:`, error?.message ?? error);
      await write(sessionId, { origin: null, returnAt: null });
    }
  });

  /**
   * The account a new session of `engine` should start on: `preferred`
   * unless the setting is on and it is marked, then the first entry of that
   * engine in the order that is not marked and that `canUse` accepts.
   */
  const pickAccount = async (engine, preferred = 'default', canUse = async () => true) => {
    const settings = await config();
    const wanted = { engine, accountId: preferred };
    if (!settings.enabled || markedUntil(wanted) === null) return preferred;
    for (const entry of rotateOrder(settings.order, wanted)) {
      if (entry.engine !== engine || markedUntil(entry) !== null) continue;
      if (await canUse(entry.accountId).catch(() => false)) return entry.accountId;
    }
    return preferred;
  };

  /** Re-arms the returns a previous server left waiting. */
  const restore = async () => {
    for (const session of await store.listSessions()) {
      const state = readLimitFallbackState(session);
      if (state?.origin && Number.isFinite(state.returnAt)) armReturn(session.id, state.returnAt);
    }
  };

  const stop = () => {
    for (const sessionId of [...returns.keys()]) cancelReturn(sessionId);
  };

  const limits = () => Object.fromEntries([...marks].filter(([, until]) => until > now()));

  return { handleLimit, returnToOrigin, pickAccount, restore, stop, limits, isMarked: (entry) => markedUntil(entry) !== null };
};

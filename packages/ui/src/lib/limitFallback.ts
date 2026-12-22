import { z } from 'zod';
import type { Session } from '@/lib/opencode/model';

/**
 * "When a limit is reached" (Settings → Engines): the order of engines and
 * accounts a session moves through when a usage limit stops it. The server
 * (`packages/web/server/lib/engine/limit-fallback.js`) reads the same shape
 * and owns the switching; this module only parses it and the per-session
 * record under `session.metadata.openchamber.limitFallback`.
 */
export const LIMIT_FALLBACK_ENGINES = ['claude', 'codex', 'antigravity'] as const;
export type LimitFallbackEngine = (typeof LIMIT_FALLBACK_ENGINES)[number];

const entrySchema = z.object({
  engine: z.enum(LIMIT_FALLBACK_ENGINES),
  accountId: z.string().trim().min(1).max(80),
  model: z.string().trim().min(1).max(200).optional().catch(undefined),
});

export type LimitFallbackEntry = z.infer<typeof entrySchema>;

export const limitFallbackSettingsSchema = z.object({
  enabled: z.boolean().catch(false),
  scope: z.enum(['all', 'vega']).catch('all'),
  order: z.array(z.unknown()).catch([]).transform((items) => {
    const seen = new Set<string>();
    return items.flatMap((item) => {
      const entry = entrySchema.safeParse(item);
      if (!entry.success) return [];
      const key = limitFallbackEntryKey(entry.data);
      if (seen.has(key)) return [];
      seen.add(key);
      return [entry.data];
    });
  }),
  returnOnReset: z.boolean().catch(true),
  notify: z.boolean().catch(true),
});

export type LimitFallbackSettings = z.infer<typeof limitFallbackSettingsSchema>;

export const DEFAULT_LIMIT_FALLBACK: LimitFallbackSettings = { enabled: false, scope: 'all', order: [], returnOnReset: true, notify: true };

export function limitFallbackEntryKey(entry: Pick<LimitFallbackEntry, 'engine' | 'accountId'>): string {
  return `${entry.engine}:${entry.accountId}`;
}

/** Moves the entry at `index` one place up (`-1`) or down (`1`); out of range leaves the order as it is. */
export function moveLimitFallbackEntry(order: readonly LimitFallbackEntry[], index: number, step: -1 | 1): LimitFallbackEntry[] {
  const target = index + step;
  if (index < 0 || target < 0 || target >= order.length) return [...order];
  const next = [...order];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

const placeSchema = z.object({
  engine: z.string(),
  accountId: z.string(),
  label: z.string(),
  model: z.string().nullish(),
});

const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('switched'), at: z.number(), from: placeSchema, to: placeSchema, resetAt: z.number() }),
  z.object({ kind: z.literal('exhausted'), at: z.number(), from: placeSchema, resetAt: z.number() }),
  z.object({ kind: z.literal('returned'), at: z.number(), from: placeSchema, to: placeSchema }),
]);

export type LimitFallbackEvent = z.infer<typeof eventSchema>;
export type LimitFallbackPlace = z.infer<typeof placeSchema>;

const sessionStateSchema = z.object({ openchamber: z.object({ limitFallback: z.object({ last: eventSchema.nullish() }) }) });

/** The last switch, stop or return the server recorded on the session, or null. */
export function getSessionLimitFallbackEvent(session: Pick<Session, 'metadata'> | null | undefined): LimitFallbackEvent | null {
  return sessionStateSchema.safeParse(session?.metadata).data?.openchamber.limitFallback.last ?? null;
}

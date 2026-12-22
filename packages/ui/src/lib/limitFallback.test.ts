import { describe, expect, test } from 'bun:test';

import { DEFAULT_LIMIT_FALLBACK, getSessionLimitFallbackEvent, limitFallbackSettingsSchema, moveLimitFallbackEntry } from './limitFallback';

const parse = (value: object) => limitFallbackSettingsSchema.safeParse(value).data;

const order = [
  { engine: 'claude' as const, accountId: 'default' },
  { engine: 'claude' as const, accountId: 'personal' },
  { engine: 'codex' as const, accountId: 'default' },
];

describe('limit fallback settings', () => {
  test('reads a missing or broken setting as off, and keeps each account once', () => {
    expect(parse({})).toEqual(DEFAULT_LIMIT_FALLBACK);
    expect(parse({ enabled: 'yes', order: [...order, order[0], { engine: 'gpt', accountId: 'x' }] })).toEqual({
      ...DEFAULT_LIMIT_FALLBACK,
      order,
    });
  });

  test('moves an entry one place and ignores a move past either end', () => {
    expect(moveLimitFallbackEntry(order, 2, -1).map((entry) => entry.engine + entry.accountId)).toEqual(['claudedefault', 'codexdefault', 'claudepersonal']);
    expect(moveLimitFallbackEntry(order, 0, -1)).toEqual(order);
    expect(moveLimitFallbackEntry(order, 2, 1)).toEqual(order);
  });

  test('reads the last switch the server recorded on the session', () => {
    const last = {
      kind: 'switched',
      at: 1,
      from: { engine: 'claude', accountId: 'default', label: 'Default', model: 'opus' },
      to: { engine: 'claude', accountId: 'personal', label: 'Kişisel', model: 'opus' },
      resetAt: 2,
    };
    expect(getSessionLimitFallbackEvent({ metadata: { openchamber: { limitFallback: { origin: null, returnAt: null, last } } } })).toEqual(last);
    expect(getSessionLimitFallbackEvent({ metadata: { openchamber: { limitFallback: { last: null } } } })).toBeNull();
    expect(getSessionLimitFallbackEvent({ metadata: {} })).toBeNull();
  });
});

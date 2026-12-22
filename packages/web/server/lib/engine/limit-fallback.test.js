import { describe, expect, it } from 'bun:test';

import { DISABLED_LIMIT_FALLBACK, describeLimitFallback, isAccountLimitError, parseLimitFallbackSettings, rotateOrder } from './limit-fallback.js';

describe('limit fallback policy', () => {
  it('switches only on an account limit, not on an overloaded provider or a bare throttle', () => {
    expect(isAccountLimitError("You've hit your limit · resets 4:30pm (Europe/Istanbul)")).toBe(true);
    expect(isAccountLimitError('Claude AI usage limit reached|1763481600')).toBe(true);
    expect(isAccountLimitError('Quota exceeded for this account')).toBe(true);
    expect(isAccountLimitError('Overloaded: 529 the API is overloaded')).toBe(false);
    expect(isAccountLimitError('429 Too Many Requests')).toBe(false);
    expect(isAccountLimitError('API Error: 500 the quota service is unavailable')).toBe(false);
    expect(isAccountLimitError('socket hang up')).toBe(false);
    expect(isAccountLimitError('')).toBe(false);
  });

  it('reads the setting off when it is missing or broken, and drops bad or repeated entries', () => {
    expect(parseLimitFallbackSettings(undefined)).toEqual(DISABLED_LIMIT_FALLBACK);
    expect(parseLimitFallbackSettings('on')).toEqual(DISABLED_LIMIT_FALLBACK);
    expect(parseLimitFallbackSettings({
      enabled: true,
      scope: 'everything',
      order: [{ engine: 'claude', accountId: 'default' }, { engine: 'claude', accountId: 'default' }, { engine: 'gpt', accountId: 'x' }, { engine: 'codex', accountId: 'a', model: 'gpt-6.1-sol' }],
    })).toEqual({
      enabled: true,
      scope: 'all',
      order: [{ engine: 'claude', accountId: 'default' }, { engine: 'codex', accountId: 'a', model: 'gpt-6.1-sol' }],
      returnOnReset: true,
      notify: true,
    });
  });

  it('tries the entries after the current one first, then the ones before it, never the current one', () => {
    const order = ['a', 'b', 'c', 'd'].map((accountId) => ({ engine: 'claude', accountId }));
    expect(rotateOrder(order, { engine: 'claude', accountId: 'c' }).map((entry) => entry.accountId)).toEqual(['d', 'a', 'b']);
    expect(rotateOrder(order, { engine: 'codex', accountId: 'c' }).map((entry) => entry.accountId)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('words the notification without account secrets', () => {
    const from = { engine: 'claude', accountId: 'default', label: 'Default' };
    const to = { engine: 'claude', accountId: 'uuid', label: 'Kişisel' };
    const { title, body } = describeLimitFallback({ kind: 'switched', session: { title: 'G22' }, from, to, resetAt: new Date(2026, 11, 21, 16, 30).getTime() });
    expect(title).toBe('G22: Claude Default hit its limit');
    expect(body).toBe('Continuing on Claude Kişisel. Claude Default resets at 16:30.');
  });
});

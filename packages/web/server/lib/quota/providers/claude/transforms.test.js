import { describe, expect, it } from 'vitest';

import { toClaudeUsage, toLimitReset } from './transforms.js';

// Trimmed capture of GET https://api.anthropic.com/api/oauth/usage for a Max account.
const LIVE_PAYLOAD = {
  five_hour: { utilization: 5.0, resets_at: '2026-08-14T19:10:00.313090+00:00' },
  seven_day: { utilization: 4.0, resets_at: '2026-08-20T15:00:00.313112+00:00' },
  seven_day_opus: null,
  seven_day_sonnet: null,
  nimbus_quill: { utilization: 0.0, resets_at: null },
  limits: [
    { kind: 'session', group: 'session', percent: 5, resets_at: '2026-08-14T19:10:00.313090+00:00', scope: null, is_active: true },
    { kind: 'weekly_all', group: 'weekly', percent: 4, resets_at: '2026-08-20T15:00:00.313112+00:00', scope: null, is_active: false },
    {
      kind: 'weekly_scoped',
      group: 'weekly',
      percent: 12,
      resets_at: '2026-08-20T15:00:00.313301+00:00',
      scope: { model: { id: null, display_name: 'Fable' }, surface: null },
      is_active: false
    }
  ],
  spend: {
    used: { amount_minor: 250, currency: 'USD', exponent: 2 },
    limit: { amount_minor: 10000, currency: 'USD', exponent: 2 },
    percent: 2.5,
    enabled: true
  }
};

describe('Claude usage transforms', () => {
  it('maps the limits array to session, weekly, and model-scoped windows', () => {
    const { windows, models } = toClaudeUsage(LIVE_PAYLOAD);

    expect(windows['5h'].usedPercent).toBe(5);
    expect(windows['5h'].resetAt).toBe(Date.parse('2026-08-14T19:10:00.313090+00:00'));
    expect(windows['7d'].usedPercent).toBe(4);
    expect(models.Fable.windows['7d'].usedPercent).toBe(12);
  });

  it('reports each window duration so callers can rank limits by urgency', () => {
    const { windows, models } = toClaudeUsage(LIVE_PAYLOAD);

    expect(windows['5h'].windowSeconds).toBe(5 * 60 * 60);
    expect(windows['7d'].windowSeconds).toBe(7 * 24 * 60 * 60);
    expect(models.Fable.windows['7d'].windowSeconds).toBe(7 * 24 * 60 * 60);
    expect(windows.extra_usage.windowSeconds).toBeNull();
  });

  it('reports extra usage as a spend window with a money label', () => {
    const { windows } = toClaudeUsage(LIVE_PAYLOAD);

    expect(windows.extra_usage.usedPercent).toBe(2.5);
    expect(windows.extra_usage.valueLabel).toBe('$2.50 / $100.00');
  });

  it('omits extra usage when the account has it disabled', () => {
    const { windows } = toClaudeUsage({ ...LIVE_PAYLOAD, spend: { ...LIVE_PAYLOAD.spend, enabled: false } });

    expect(windows.extra_usage).toBeUndefined();
  });

  it('falls back to the legacy named fields when no limits array is present', () => {
    const { windows, models } = toClaudeUsage({ five_hour: LIVE_PAYLOAD.five_hour, seven_day: LIVE_PAYLOAD.seven_day });

    expect(windows['5h'].usedPercent).toBe(5);
    expect(windows['7d'].usedPercent).toBe(4);
    expect(models).toEqual({});
  });

  it('ignores unknown limit kinds instead of inventing windows for them', () => {
    const { windows } = toClaudeUsage({ limits: [{ kind: 'iguana_necktie', percent: 90, resets_at: null }] });

    expect(windows).toEqual({});
  });

  it('returns empty usage for a malformed payload', () => {
    expect(toClaudeUsage(null)).toEqual({ windows: {}, models: {} });
    expect(toClaudeUsage({ limits: 'nope' })).toEqual({ windows: {}, models: {} });
  });
});

describe('Claude limit reset', () => {
  const NOW = Date.parse('2026-12-22T10:00:00Z');
  const GRANT = {
    id: 'full-reset-1',
    type: 'full',
    resets_left: 1,
    starts_at: '2026-12-01T00:00:00Z',
    ends_at: '2026-12-25T08:00:00Z',
    clears: ['five_hour', 'seven_day'],
    paused: false,
    usable_now: true,
    use_requires_limit: false,
    gives_back_weekly: false,
  };
  const offer = (grant = {}, overrides = {}) => ({
    cedar_ember: {
      eligible: true,
      at_limit: false,
      grants: [{ ...GRANT, ...grant }],
      next_grant_id: 'full-reset-1',
      weekly_resets_at: '2026-12-24T00:00:00Z',
      cooldown_until: null,
      ...overrides,
    },
  });
  const read = (grant, overrides) => toLimitReset(offer(grant, overrides), NOW);

  it('reports a usable grant with its expiry and the weekly renewal', () => {
    expect(read()).toEqual({
      grantId: 'full-reset-1',
      kind: 'full',
      status: 'ready',
      resetsLeft: 1,
      expiresAt: Date.parse('2026-12-25T08:00:00Z'),
      weeklyResetsAt: Date.parse('2026-12-24T00:00:00Z'),
    });
    expect(read({ ends_at: null }, { weekly_resets_at: null })).toMatchObject({ expiresAt: null, weeklyResetsAt: null });
  });

  it('reports nothing when Anthropic does not offer the reset to this client', () => {
    expect(toLimitReset({ cedar_ember: null }, NOW)).toBeNull();
    expect(read({}, { eligible: false, ineligible_reason: 'surface', grants: [], next_grant_id: null })).toBeNull();
    expect(read({}, { eligible: false })).toBeNull();
  });

  it('drops grants that are spent, over or not started', () => {
    for (const grant of [
      { resets_left: 0 }, { resets_left: undefined }, { resets_left: '1' },
      { ends_at: '2026-12-21T00:00:00Z' }, { starts_at: '2026-12-23T00:00:00Z' },
      { id: undefined }, { id: '../other' },
    ]) {
      expect(read(grant), JSON.stringify(grant)).toBeNull();
    }
  });

  it('prefers the grant Anthropic would use next and holds back any other', () => {
    const grants = [{ ...GRANT, id: 'later' }, { ...GRANT, id: 'next' }];
    expect(read({}, { grants, next_grant_id: 'next' })).toMatchObject({ grantId: 'next', status: 'ready' });
    expect(read({}, { grants, next_grant_id: null })).toMatchObject({ grantId: 'later', status: 'blocked' });
  });

  it('is ready only when Anthropic would accept the reset now', () => {
    expect(read({ paused: true }).status).toBe('blocked');
    expect(read({ usable_now: false }).status).toBe('blocked');
    expect(read({ usable_now: undefined }).status).toBe('blocked');
    expect(read({}, { cooldown_until: '2026-12-22T11:00:00Z' }).status).toBe('blocked');
    expect(read({}, { cooldown_until: '2026-12-22T09:00:00Z' }).status).toBe('ready');
    expect(read({ use_requires_limit: true }).status).toBe('needsLimit');
    expect(read({ usable_now: false, unavailable_reason: 'needs_limit' }).status).toBe('needsLimit');
    expect(read({ use_requires_limit: true }, { at_limit: true }).status).toBe('ready');
  });

  it('says which limits the grant renews', () => {
    expect(read({ type: 'session' }).kind).toBe('session');
    expect(read({ type: 'weekly' }).kind).toBe('weekly');
    expect(read({ type: 'weekly', gives_back_weekly: true }).kind).toBe('fable');
    expect(read({ type: undefined, clears: ['five_hour'] }).kind).toBe('session');
    expect(read({ type: undefined, clears: ['seven_day'] }).kind).toBe('weekly');
    expect(read({ type: undefined }).kind).toBe('full');
  });

  it('reads an unknown shape as no reset', () => {
    for (const cedar_ember of ['yes', [], { eligible: 'true' }, { eligible: true }, { eligible: true, grants: 'one' }, { eligible: true, grants: [null, 3] }]) {
      expect(toLimitReset({ cedar_ember }, NOW)).toBeNull();
    }
    expect(toLimitReset(null, NOW)).toBeNull();
  });
});

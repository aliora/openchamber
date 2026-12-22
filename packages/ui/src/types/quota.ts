export type QuotaProviderId = 'claude' | 'codex' | 'antigravity';

export interface UsageWindow {
  usedPercent: number | null;
  remainingPercent: number | null;
  windowSeconds: number | null;
  resetAfterSeconds: number | null;
  resetAt: number | null;
  resetAtFormatted: string | null;
  resetAfterFormatted: string | null;
  valueLabel?: string | null;
}

interface UsageWindows {
  windows: Record<string, UsageWindow>;
}

interface ProviderUsage extends UsageWindows {
  models?: Record<string, UsageWindows>;
}

/** A one-time limit reset the provider granted this account. */
export interface LimitReset {
  grantId: string;
  /** Which limits it renews; `fable` gives back Fable's weekly usage and the 5-hour limit. */
  kind: 'full' | 'session' | 'weekly' | 'fable';
  /**
   * `ready` can be used here and now. `unconfirmed` was sent without a clear
   * answer and must not be sent again. `page` is usable, but not from this client.
   */
  status: 'ready' | 'needsLimit' | 'blocked' | 'unconfirmed' | 'page';
  expiresAt: number | null;
  /** When the weekly limit renews without using the reset. */
  weeklyResetsAt: number | null;
}

export interface ProviderResult {
  providerId: QuotaProviderId;
  providerName: string;
  ok: boolean;
  configured: boolean;
  /** Omitted by runtimes that only support the ambient CLI sign-in. */
  accountId?: string;
  error?: string;
  /** Subscription tier reported by the provider, when it exposes one. */
  planLabel?: string | null;
  limitReset?: LimitReset | null;
  usage: ProviderUsage | null;
  fetchedAt: number;
}

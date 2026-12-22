import React from 'react';
import { Button } from '@/components/ui/button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { useEngineAccountName } from '@/hooks/useSessionEngineAccount';
import { useI18n } from '@/lib/i18n';
import { formatQuotaResetLabel, formatQuotaValueLabel } from '@/lib/quota';
import { cn } from '@/lib/utils';
import type { TimeFormatPreference } from '@/stores/useUIStore';
import type { LimitReset, UsageWindow } from '@/types';
import { LimitResetControl } from './LimitResetControl';
import type { UsageProviderGroup } from './usageGroups';

const getWindowValueClass = (window: UsageWindow): string => {
  const usedPercent = window.usedPercent;
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return 'text-foreground';
  if (usedPercent >= 80) return 'text-[var(--status-error)]';
  if (usedPercent >= 50) return 'text-[var(--status-warning)]';
  return 'text-foreground';
};

const LimitResetCardRow: React.FC<{ group: UsageProviderGroup; limitReset: LimitReset | null }> = ({ group, limitReset }) => {
  const { t } = useI18n();
  const accountName = useEngineAccountName();
  const account = group.accountId ? accountName(group.providerId, group.accountId) : undefined;
  return (
    <LimitResetControl
      accountName={account ? t('chat.workStatus.usage.providerAccount', { provider: group.providerName, account }) : group.providerName}
      accountId={group.accountId}
      limitReset={limitReset}
    >
      {(row) => (
        <div className="mt-1.5 flex min-w-0 items-center justify-between gap-3">
          <span className="min-w-0 flex-1">
            <span className="block truncate typography-ui-label text-muted-foreground">{row.label}</span>
            {row.note ? <span className="block typography-micro text-muted-foreground">{row.note}</span> : null}
          </span>
          <Button size="xs" variant="outline" onClick={row.onAction} aria-label={row.actionAriaLabel}>{row.actionLabel}</Button>
        </div>
      )}
    </LimitResetControl>
  );
};

/**
 * One lightly tinted card per provider, each holding a run of quota windows.
 *
 * Built for narrow columns: labels truncate, values stay pinned right, and
 * nothing relies on horizontal room the container may not have. Shared by the
 * mobile session-metadata popover and the work-status panel.
 */
export const UsageProviderCards: React.FC<{
  groups: UsageProviderGroup[];
  displayMode: 'usage' | 'remaining';
  timeFormatPreference: TimeFormatPreference;
  className?: string;
}> = ({ groups, displayMode, timeFormatPreference, className }) => (
  <div className={cn('space-y-1.5', className)}>
    {groups.map((group) => (
      <div key={group.providerId} className="min-w-0 rounded-xl bg-foreground/[0.03] p-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderLogo providerId={group.providerId} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate typography-ui-label font-medium text-foreground">
            {group.providerName}
          </span>
          {group.planLabel ? (
            <span className="shrink-0 typography-micro capitalize text-muted-foreground">
              {group.planLabel}
            </span>
          ) : null}
          {group.status && group.rows.length === 0 ? (
            <span className="shrink-0 truncate typography-micro text-muted-foreground">{group.status}</span>
          ) : null}
        </div>

        {group.rows.length > 0 ? (
          <div className="mt-1.5 space-y-1">
            {group.rows.map((row) => {
              const displayPercent = displayMode === 'remaining'
                ? row.window.remainingPercent
                : row.window.usedPercent;
              const metricLabel = formatQuotaValueLabel(row.window.valueLabel, displayPercent);
              const resetLabel = formatQuotaResetLabel(
                row.window.resetAt,
                row.window.resetAfterFormatted ?? row.window.resetAtFormatted,
                timeFormatPreference,
              );
              return (
                <div key={row.key} className="flex min-w-0 items-baseline justify-between gap-3">
                  <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                    <span className="shrink-0 truncate typography-ui-label text-muted-foreground">
                      {row.subtitle ? `${row.subtitle} · ${row.label}` : row.label}
                    </span>
                    {resetLabel ? (
                      <span className="min-w-0 truncate typography-micro text-muted-foreground">
                        {resetLabel}
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 typography-ui-label font-semibold tabular-nums',
                      getWindowValueClass(row.window),
                    )}
                  >
                    {metricLabel === '-' ? '' : metricLabel}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}

        {group.status && group.rows.length > 0 ? (
          <div className="mt-1.5 typography-micro text-muted-foreground">{group.status}</div>
        ) : null}

        {group.limitReset !== undefined ? <LimitResetCardRow group={group} limitReset={group.limitReset} /> : null}
      </div>
    ))}
  </div>
);

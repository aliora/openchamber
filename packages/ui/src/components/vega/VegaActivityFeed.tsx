import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { useI18n } from '@/lib/i18n';
import type { VegaActivity } from '@/lib/vega/vega-client';
import { cn } from '@/lib/utils';

import type { VegaActivityRow } from './useVegaSession';
import { ACTIVITY_VISIBLE_MS, visibleActivity } from './vega-display';

const ACTIVITY_FADE_MS = 600;
const ACTIVITY_TICK_MS = 250;

const KIND_ICONS = {
  read: 'file-text',
  write: 'file-edit',
  command: 'terminal',
  search: 'search',
  web: 'global',
  agent: 'robot',
  other: 'tools',
  approval: 'shield-check',
} as const satisfies Record<VegaActivity['kind'], IconName>;

/** What the followed jobs are doing, one line per tool call; each line fades after a few seconds and is never read aloud. */
export const VegaActivityFeed: React.FC<{ rows: VegaActivityRow[]; className?: string }> = ({ rows, className }) => {
  const { t } = useI18n();
  const [now, setNow] = React.useState(() => Date.now());
  const live = visibleActivity(rows, Math.max(now, Date.now()));
  const hasLive = live.length > 0;

  React.useEffect(() => {
    if (!hasLive) return;
    const timer = setInterval(() => setNow(Date.now()), ACTIVITY_TICK_MS);
    return () => clearInterval(timer);
  }, [hasLive, rows]);

  return (
    <ul aria-label={t('vega.activity.label')} className={cn('pointer-events-none flex flex-col gap-1', className)}>
      {live.map((row) => (
        <li
          key={row.id}
          className={cn(
            'flex min-w-0 max-w-full items-center gap-2 self-start rounded-md bg-surface-elevated/90 px-2 py-1 typography-meta text-muted-foreground shadow-sm transition-opacity duration-500',
            now - row.receivedAt > ACTIVITY_VISIBLE_MS - ACTIVITY_FADE_MS && 'opacity-0',
          )}
        >
          <Icon name={KIND_ICONS[row.kind]} className={cn('size-3.5 shrink-0', row.kind === 'approval' && 'text-[var(--status-success)]')} />
          <span className="truncate">{row.label}</span>
        </li>
      ))}
    </ul>
  );
};

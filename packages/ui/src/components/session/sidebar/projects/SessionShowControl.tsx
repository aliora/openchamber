import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import { sessionTreeRowPaddingLeft } from '../sessions/sessionTreeGeometry';

type SessionShowControlProps = {
  hiddenCount: number;
  canShowFewer: boolean;
  /** Tree level of the rows it closes, or `flat` under gutterless rows. */
  level: number | 'flat';
  onShowMore: () => void;
  onShowFewer: () => void;
};

const FLAT_INSET_PX = 10;

/**
 * The line that closes a list: Show more with the number of rows still hidden,
 * and Show fewer beside it, or in its place once nothing is hidden. On tree
 * rows the chevron takes the rows' chevron slot, so the label lines up with
 * their titles.
 */
export const SessionShowControl: React.FC<SessionShowControlProps> = ({ hiddenCount, canShowFewer, level, onShowMore, onShowFewer }) => {
  const { t } = useI18n();
  const hasMore = hiddenCount > 0;
  const fewerLabel = t('sessions.sidebar.group.showFewer');
  return (
    <div className="flex h-7 items-center gap-1 pe-1.5 text-xs text-muted-foreground">
      <button
        type="button"
        className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md pe-1.5 text-start transition-colors hover:text-foreground focus-visible:bg-interactive-hover/60 focus-visible:text-foreground focus-visible:outline-none"
        style={{ paddingInlineStart: level === 'flat' ? FLAT_INSET_PX : sessionTreeRowPaddingLeft(level) }}
        onClick={hasMore ? onShowMore : onShowFewer}
      >
        <Icon name={hasMore ? 'arrow-down-s' : 'arrow-up-s'} className="size-3.5 shrink-0" />
        <span className="truncate">{hasMore ? t('sessions.sidebar.group.showMore') : fewerLabel}</span>
        {hasMore ? (
          <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--foreground)_7%,transparent)] px-1.5 text-[11px] leading-4 tabular-nums">{hiddenCount}</span>
        ) : null}
      </button>
      {hasMore && canShowFewer ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-interactive-hover/50 hover:text-foreground focus-visible:bg-interactive-hover/60 focus-visible:text-foreground focus-visible:outline-none"
              aria-label={fewerLabel}
              onClick={onShowFewer}
            >
              <Icon name="arrow-up-s" className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">{fewerLabel}</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
};

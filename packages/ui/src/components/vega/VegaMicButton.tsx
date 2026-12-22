import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import type { VegaMicStatus } from './useVegaSession';

/** The big round button: opens the microphone, and during a call mutes it without ending the call. */
export const VegaMicButton: React.FC<{
  status: VegaMicStatus;
  callActive: boolean;
  onPress: () => void;
  className?: string;
}> = ({ status, callActive, onPress, className }) => {
  const { t } = useI18n();
  const on = status === 'on';
  const muted = callActive && status === 'off';
  const label = on ? t('vega.mic.stop') : t('vega.mic.start');

  return (
    <button
      type="button"
      onClick={onPress}
      disabled={status === 'starting'}
      aria-label={label}
      aria-pressed={on}
      title={label}
      className={cn(
        'oc-raised-button flex size-12 shrink-0 items-center justify-center rounded-full transition-opacity disabled:opacity-60',
        on && 'bg-primary text-primary-foreground',
        muted && 'bg-[var(--status-error-background)] text-[var(--status-error)]',
        !on && !muted && 'oc-raised bg-surface-elevated text-foreground',
        className,
      )}
    >
      <Icon name={muted || status === 'denied' ? 'mic-off' : 'mic'} className="size-5" />
    </button>
  );
};

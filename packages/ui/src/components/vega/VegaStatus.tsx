import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useDurationTickerNow, useWaitingBlink } from '@/hooks/useDurationTicker';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import type { VegaVoiceEngine, VegaVoiceStages } from '@/lib/vega/vega-client';

import { VEGA_STATE_LABEL_KEY, type VegaDisplayState } from './vega-display';

const DOT_CLASS = {
  offline: 'bg-muted-foreground',
  asleep: 'bg-muted-foreground',
  connecting: 'bg-[var(--status-warning)]',
  listening: 'bg-[var(--status-success)]',
  muted: 'bg-[var(--status-error)]',
  thinking: 'bg-[var(--status-info)]',
  speaking: 'bg-[var(--primary-base)]',
} as const satisfies Record<VegaDisplayState, string>;

export const VegaStatusDot: React.FC<{ state: VegaDisplayState; className?: string }> = ({ state, className }) => {
  const blink = useWaitingBlink(state === 'connecting' || state === 'thinking');
  return <span aria-hidden className={cn('inline-block size-1.5 shrink-0 rounded-full', DOT_CLASS[state], blink, className)} />;
};

// Service names are product names, so they stay untranslated.
const SPEECH_SERVICES = new Map([['elevenlabs', 'ElevenLabs'], ['google', 'Google']]);

/** The voice Vega speaks with now. */
export const VegaEngineBadge: React.FC<{ engine: VegaVoiceEngine; stages: VegaVoiceStages | null }> = ({ engine, stages }) => {
  const { t } = useI18n();
  const service = engine === 'fallback' ? SPEECH_SERVICES.get(stages?.speech.stage ?? '') : undefined;
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded border border-border/60 px-1.5 typography-micro text-muted-foreground">
      {service ?? t(engine === 'fallback' ? 'vega.engine.fallback' : 'vega.engine.gemini')}
    </span>
  );
};

export const VegaStatusPill: React.FC<{ state: VegaDisplayState }> = ({ state }) => {
  const { t } = useI18n();
  return (
    <span className="oc-tile-inset inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 typography-ui-label text-foreground" role="status">
      <VegaStatusDot state={state} />
      {t(VEGA_STATE_LABEL_KEY[state])}
    </span>
  );
};

const MINUTE_MS = 60_000;

/** Shown while the conversation grant holds; pressing it revokes the grant at once. */
export const VegaAutoApproveBadge: React.FC<{ until: number | null; onRevoke: () => void }> = ({ until, onRevoke }) => {
  const { t } = useI18n();
  const now = useDurationTickerNow(until !== null);
  const minutes = until === null ? 60 : Math.max(1, Math.ceil((until - now) / MINUTE_MS));
  return (
    <button
      type="button"
      onClick={onRevoke}
      title={t('vega.autoApprove.revoke')}
      aria-label={`${t('vega.autoApprove.badge', { minutes })}. ${t('vega.autoApprove.revoke')}`}
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-[var(--status-warning-background)] px-2.5 typography-ui-label text-foreground"
    >
      <Icon name="shield-check" className="size-3.5" />
      {t('vega.autoApprove.badge', { minutes })}
    </button>
  );
};

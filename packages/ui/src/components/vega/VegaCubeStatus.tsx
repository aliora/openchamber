import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { useI18n } from '@/lib/i18n';
import type { VegaActivity } from '@/lib/vega/vega-client';

import type { VegaActivityRow } from './useVegaSession';
import { ACTIVITY_VISIBLE_MS, liveStep, VEGA_STATE_LABEL_KEY, type VegaDisplayState } from './vega-display';

const STATE_ICON = {
  listening: 'voiceprint',
  thinking: 'brain',
  speaking: 'volume-up',
} as const satisfies Partial<Record<VegaDisplayState, IconName>>;

/** The states worth a line under the cube; the header already names the others. */
const shownState = (state: VegaDisplayState): keyof typeof STATE_ICON | null => (
  state === 'listening' || state === 'thinking' || state === 'speaking' ? state : null
);

const STEP_ICON = {
  read: 'file-text',
  write: 'file-edit',
  command: 'terminal',
  search: 'search',
  web: 'global',
  agent: 'robot',
  other: 'tools',
  approval: 'shield-check',
} as const satisfies Record<VegaActivity['kind'], IconName>;

/** The newest job step, until it has been on screen long enough. */
const useLiveStep = (activity: VegaActivityRow[]): VegaActivityRow | null => {
  const [now, setNow] = React.useState(() => Date.now());
  const latestAt = activity.at(-1)?.receivedAt;

  React.useEffect(() => {
    if (latestAt === undefined) return;
    const left = latestAt + ACTIVITY_VISIBLE_MS - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(timer);
  }, [latestAt]);

  return liveStep(activity, Math.max(now, Date.now()));
};

/**
 * The cube and one line under it: the newest job step for a few seconds, otherwise what Vega is doing. The line
 * keeps its height while empty, so the dock never grows. Only the state is announced to screen readers; a job can
 * take a step every second.
 */
export const VegaCubeStatus: React.FC<{ state: VegaDisplayState; activity: VegaActivityRow[]; children: React.ReactNode }> = ({ state, activity, children }) => {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion() ?? false;
  const latestStep = useLiveStep(activity);
  const step = state === 'offline' ? null : latestStep;
  const shown = shownState(state);
  const stateLabel = shown ? t(VEGA_STATE_LABEL_KEY[shown]) : undefined;
  const icon = step ? STEP_ICON[step.kind] : shown && STATE_ICON[shown];

  return (
    <div className="flex min-w-0 flex-col items-center gap-0.5">
      <div role="status" aria-label={stateLabel}>{children}</div>
      <div className="h-4 max-w-full typography-micro text-muted-foreground" aria-hidden={!step}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={step?.id ?? state}
            className="flex h-4 items-center justify-center gap-1"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.18 }}
          >
            {icon ? <Icon name={icon} className="size-3.5 shrink-0" /> : null}
            <span className="truncate">{step?.label ?? stateLabel}</span>
          </motion.span>
        </AnimatePresence>
      </div>
    </div>
  );
};

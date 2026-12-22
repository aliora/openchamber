import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { type I18nKey, useI18n } from '@/lib/i18n';

import type { VegaActivityRow } from './useVegaSession';
import { ACTIVITY_VISIBLE_MS, type VegaDisplayState } from './vega-display';
import { deriveActivityStatus, type VegaActivityStatus } from './vega-timeline';

const STATUS_ICON = {
  listening: 'voiceprint',
  thinking: 'brain',
  writing: 'quill-pen',
  command: 'command',
  speaking: 'volume-up',
} as const satisfies Record<VegaActivityStatus, IconName>;

const STATUS_LABEL_KEY = {
  listening: 'vega.state.listening',
  thinking: 'vega.state.thinking',
  writing: 'vega.activity.writing',
  command: 'vega.activity.command',
  speaking: 'vega.state.speaking',
} as const satisfies Record<VegaActivityStatus, I18nKey>;

/** The status for now, recomputed when the latest activity row runs out. */
const useActivityStatus = (state: VegaDisplayState, activity: VegaActivityRow[]): VegaActivityStatus | null => {
  const [now, setNow] = React.useState(() => Date.now());
  const latestAt = activity.at(-1)?.receivedAt;

  React.useEffect(() => {
    if (latestAt === undefined) return;
    const left = latestAt + ACTIVITY_VISIBLE_MS - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), left);
    return () => clearTimeout(timer);
  }, [latestAt]);

  return deriveActivityStatus(state, activity, Math.max(now, Date.now()));
};

const Fade: React.FC<{ id: string; reduceMotion: boolean; children: React.ReactNode }> = ({ id, reduceMotion, children }) => (
  <AnimatePresence mode="wait" initial={false}>
    <motion.span
      key={id}
      className="flex items-center justify-center"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.18 }}
    >
      {children}
    </motion.span>
  </AnimatePresence>
);

/** The cube with what Vega is doing: an icon above it and a short label below, both from live events. */
export const VegaCubeStatus: React.FC<{ state: VegaDisplayState; activity: VegaActivityRow[]; children: React.ReactNode }> = ({ state, activity, children }) => {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion() ?? false;
  const status = useActivityStatus(state, activity);
  const label = status ? t(STATUS_LABEL_KEY[status]) : '';

  return (
    <div className="flex shrink-0 flex-col items-center gap-1" role="status" aria-label={label || undefined}>
      <div className="h-4 text-muted-foreground" aria-hidden>
        <Fade id={status ?? 'none'} reduceMotion={reduceMotion}>
          {status ? <Icon name={STATUS_ICON[status]} className="size-4" /> : null}
        </Fade>
      </div>
      {children}
      <div className="h-4 typography-micro text-muted-foreground" aria-hidden>
        <Fade id={status ?? 'none'} reduceMotion={reduceMotion}>{label}</Fade>
      </div>
    </div>
  );
};

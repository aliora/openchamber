import type { I18nKey } from '@/lib/i18n';
import type { VegaConnection, VegaJob, VegaJobStep, VegaVoiceState } from '@/lib/vega/vega-client';

import type { VegaActivityRow } from './useVegaSession';

export type VegaDisplayState = VegaVoiceState | 'offline' | 'muted';

export const toDisplayState = (connection: VegaConnection, voiceState: VegaVoiceState, micMuted = false): VegaDisplayState => {
  if (connection !== 'open') return 'offline';
  return voiceState === 'listening' && micMuted ? 'muted' : voiceState;
};

export const VEGA_STATE_LABEL_KEY = {
  offline: 'vega.state.offline',
  asleep: 'vega.state.asleep',
  connecting: 'vega.state.connecting',
  listening: 'vega.state.listening',
  muted: 'vega.state.muted',
  thinking: 'vega.state.thinking',
  speaking: 'vega.state.speaking',
} as const satisfies Record<VegaDisplayState, I18nKey>;

export const VEGA_JOB_STATUS_KEY = {
  running: 'vega.job.status.running',
  waiting: 'vega.job.status.waiting',
  done: 'vega.job.status.done',
  error: 'vega.job.status.error',
} as const satisfies Record<VegaJob['status'], I18nKey>;

export const VEGA_JOB_STEP_KEY = {
  read: 'vega.job.step.read',
  write: 'vega.job.step.write',
  command: 'vega.job.step.command',
  test: 'vega.job.step.test',
  search: 'vega.job.step.search',
  web: 'vega.job.step.web',
  agent: 'vega.job.step.agent',
  other: 'vega.job.step.other',
} as const satisfies Record<VegaJobStep['kind'], I18nKey>;

export const VEGA_JOB_STATUS_TEXT_CLASS = {
  running: 'text-muted-foreground',
  waiting: 'text-[var(--status-warning-text)]',
  done: 'text-[var(--status-success-text)]',
  error: 'text-[var(--status-error-text)]',
} as const satisfies Record<VegaJob['status'], string>;

export const ACTIVITY_VISIBLE_MS = 4000;

/** The newest job step, or null once it has been on screen long enough. */
export const liveStep = (rows: VegaActivityRow[], now: number): VegaActivityRow | null => {
  const latest = rows.at(-1);
  return latest && now - latest.receivedAt < ACTIVITY_VISIBLE_MS ? latest : null;
};

import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { useDurationTickerNow, useWaitingBlink } from '@/hooks/useDurationTicker';
import { useI18n } from '@/lib/i18n';
import type { VegaJob, VegaPendingItem } from '@/lib/vega/vega-client';
import { cn } from '@/lib/utils';

import { VEGA_JOB_STATUS_KEY, VEGA_JOB_STATUS_TEXT_CLASS, VEGA_JOB_STEP_KEY } from './vega-display';

export type VegaJobActions = {
  onOpen: (job: VegaJob) => void;
  onShow: (job: VegaJob) => void;
  onAnswer: (item: VegaPendingItem, answer: string) => void;
};

const MINUTE_S = 60;
const HOUR_S = 3600;

const useElapsedLabel = (job: VegaJob): string => {
  const { t } = useI18n();
  const live = job.endedAt === undefined;
  const now = useDurationTickerNow(live);
  const seconds = Math.max(0, Math.floor(((job.endedAt ?? now) - job.startedAt) / 1000));
  if (seconds < MINUTE_S) return t('vega.duration.seconds', { seconds });
  const minutes = Math.floor(seconds / MINUTE_S);
  if (seconds < HOUR_S) {
    return live ? t('vega.duration.minutes', { minutes }) : t('vega.duration.minutesSeconds', { minutes, seconds: seconds % MINUTE_S });
  }
  return t('vega.duration.hoursMinutes', { hours: Math.floor(seconds / HOUR_S), minutes: minutes % MINUTE_S });
};

const StatusMark: React.FC<{ status: VegaJob['status'] }> = ({ status }) => {
  const blink = useWaitingBlink(status === 'running');
  if (status === 'done') return <Icon name="check" className="size-3.5" />;
  if (status === 'error') return <Icon name="close" className="size-3.5" />;
  return <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', status === 'waiting' ? 'bg-[var(--status-warning)]' : 'bg-[var(--status-info)]', blink)} />;
};

const pendingBackground = (item: VegaPendingItem): string => (
  item.irreversible ? 'bg-[var(--status-error-background)]' : 'bg-[var(--status-warning-background)]'
);

const PendingBlock: React.FC<{ item: VegaPendingItem; actions: VegaJobActions }> = ({ item, actions }) => {
  const { t } = useI18n();
  const [answer, setAnswer] = React.useState('');
  const submitAnswer = () => {
    if (!answer.trim()) return;
    actions.onAnswer(item, answer.trim());
    setAnswer('');
  };

  return (
    <div className="space-y-2">
      <p className="typography-ui-label font-medium text-foreground">{item.title}</p>
      {item.detail ? (
        <pre className="oc-tile-inset max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md px-2.5 py-1.5 typography-code text-foreground">{item.detail}</pre>
      ) : null}
      {item.kind === 'form' ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submitAnswer();
          }}
        >
          <input
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder={t('vega.pending.answerPlaceholder')}
            aria-label={t('vega.pending.answerPlaceholder')}
            className="oc-raised oc-field h-8 min-w-0 flex-1 rounded-md bg-surface-elevated px-3 typography-ui-label text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <Button type="submit" size="sm" disabled={!answer.trim()}>{t('vega.pending.send')}</Button>
        </form>
      ) : null}
    </div>
  );
};

/** A job Vega started, as a compact line in the conversation; a question waiting on it shows at the end of the conversation. */
export const VegaJobCard: React.FC<{ job: VegaJob; actions: VegaJobActions }> = ({ job, actions }) => {
  const { t } = useI18n();
  const elapsed = useElapsedLabel(job);
  const step = job.status === 'running' ? job.step : undefined;
  const statusLabel = step ? t(VEGA_JOB_STEP_KEY[step.kind], { detail: step.detail }) : t(VEGA_JOB_STATUS_KEY[job.status]);

  return (
    <article
      className={cn('max-w-[85%] space-y-2 rounded-xl px-3 py-2', job.pending ? pendingBackground(job.pending) : 'oc-tile')}
      aria-label={job.title}
    >
      <div className="flex items-center gap-2">
        <Icon name="terminal" className="size-3.5 shrink-0 text-muted-foreground" />
        <h3 className="min-w-0 flex-1 truncate typography-ui-label font-medium text-foreground" title={job.title}>{job.title}</h3>
        <span className="oc-tile-inset shrink-0 rounded px-1.5 typography-micro text-foreground">{job.hostLabel}</span>
      </div>
      <div className="flex items-center gap-x-2 gap-y-1 typography-meta max-sm:flex-wrap">
        {/* A whole row on a phone, where the step would be cut to a few letters next to the buttons. */}
        <div className={cn('flex min-w-0 items-center gap-2', job.status === 'running' && 'max-sm:basis-full')}>
          <span className={cn('inline-flex min-w-0 items-center gap-1.5', VEGA_JOB_STATUS_TEXT_CLASS[job.status])}>
            <StatusMark status={job.status} />
            <span className="truncate" title={step && statusLabel}>{statusLabel}</span>
          </span>
          <span className="shrink-0 tabular-nums text-muted-foreground">{elapsed}</span>
        </div>
        {job.pending ? null : (
          <span className="ms-auto flex shrink-0 gap-1">
            <Button size="xs" variant="ghost" onClick={() => actions.onOpen(job)}>{t('vega.job.open')}</Button>
            <Button size="xs" variant="ghost" onClick={() => actions.onShow(job)}>{t('vega.job.show')}</Button>
          </span>
        )}
      </div>
    </article>
  );
};

/** An open question, kept at the end of the conversation so it never goes unseen. */
export const VegaPendingCard: React.FC<{ item: VegaPendingItem; actions: VegaJobActions }> = ({ item, actions }) => (
  <div className={cn('max-w-[85%] rounded-xl px-3 py-2', pendingBackground(item))}>
    <PendingBlock item={item} actions={actions} />
  </div>
);

import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { formatResumeTime } from '@/lib/sessionAutoResume';
import { getSessionLimitFallbackEvent, type LimitFallbackEvent, type LimitFallbackPlace } from '@/lib/limitFallback';
import { useSessionSelector } from '@/sync/sync-context';

const ENGINE_NAMES = new Map([['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity']]);

const sameEvent = (left: LimitFallbackEvent | null, right: LimitFallbackEvent | null): boolean => (
  left?.kind === right?.kind && left?.at === right?.at
);

/** Under a session the server moved after a usage limit: from where, to where, and when the first account resets. */
export const SessionLimitFallbackNotice: React.FC<{ sessionId: string; directory?: string }> = ({ sessionId, directory }) => {
  const { t, locale } = useI18n();
  const event = useSessionSelector(sessionId, directory, getSessionLimitFallbackEvent, sameEvent);
  if (!event) return null;

  const place = (value: LimitFallbackPlace) => `${ENGINE_NAMES.get(value.engine) ?? value.engine} · ${value.accountId === 'default' ? t('engines.accounts.ambient') : value.label}`;
  const text = event.kind === 'switched'
    ? t('chat.limitFallback.switched', { from: place(event.from), to: place(event.to), time: formatResumeTime(event.resetAt, locale) })
    : event.kind === 'exhausted'
      ? t('chat.limitFallback.exhausted', { time: formatResumeTime(event.resetAt, locale) })
      : t('chat.limitFallback.returned', { to: place(event.to) });

  return (
    <div className="chat-message-column">
      <div role="status" data-testid="limit-fallback-notice" className="mt-2 flex items-center gap-2 rounded-lg bg-[var(--surface-muted)] px-3 py-2">
        <Icon name={event.kind === 'exhausted' ? 'time' : 'arrow-left-right'} className="size-3.5 shrink-0 text-muted-foreground" />
        <span dir="auto" className="typography-meta text-foreground">{text}</span>
      </div>
    </div>
  );
};

import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useDurationTickerNow } from '@/hooks/useDurationTicker';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { startCallAudioSession, stopCallAudioSession } from '@/lib/nativeVega';
import { cn } from '@/lib/utils';

const CallButton: React.FC<{ icon: React.ReactNode; labelKey: I18nKey; pressed?: boolean; tone?: 'end' | 'muted'; onClick: () => void }> = ({ icon, labelKey, pressed, tone, onClick }) => {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      className="flex flex-col items-center gap-1.5 typography-meta text-foreground"
    >
      <span
        className={cn(
          'flex size-14 items-center justify-center rounded-full',
          tone === 'end' && 'bg-[var(--status-error)] text-[var(--status-error-foreground)]',
          tone === 'muted' && 'bg-[var(--status-error-background)] text-[var(--status-error)]',
          !tone && (pressed ? 'bg-interactive-selection text-interactive-selection-foreground' : 'oc-raised-button oc-raised bg-surface-elevated'),
        )}
      >
        {icon}
      </span>
      {t(labelKey)}
    </button>
  );
};

/**
 * The call controls that take the composer's place during a call: the call
 * clock, mute, speaker and end. While mounted they hold the call audio
 * session (on iOS it keeps talking with the screen locked). The conversation
 * stays on screen above them.
 */
export const VegaCallControls: React.FC<{
  micOn: boolean;
  speakerMuted: boolean;
  onToggleMic: () => void;
  onToggleSpeaker: () => void;
  onEnd: () => void;
}> = ({ micOn, speakerMuted, onToggleMic, onToggleSpeaker, onEnd }) => {
  const [startedAt] = React.useState(() => Date.now());
  const now = useDurationTickerNow(true);
  const elapsedSeconds = Math.floor((now - startedAt) / 1000);
  const clock = `${Math.floor(elapsedSeconds / 60)}:${String(elapsedSeconds % 60).padStart(2, '0')}`;

  React.useEffect(() => {
    void startCallAudioSession();
    return () => {
      void stopCallAudioSession();
    };
  }, []);

  return (
    <div className="flex flex-col items-center gap-3">
      <span className="typography-meta tabular-nums text-muted-foreground">{clock}</span>
      <div className="flex w-full max-w-sm justify-between">
        <CallButton icon={<Icon name={micOn ? 'mic' : 'mic-off'} className="size-6" />} labelKey={micOn ? 'vega.call.mute' : 'vega.state.muted'} pressed={!micOn} tone={micOn ? undefined : 'muted'} onClick={onToggleMic} />
        <CallButton icon={<Icon name={speakerMuted ? 'volume-mute' : 'volume-up'} className="size-6" />} labelKey="vega.call.speaker" pressed={!speakerMuted} onClick={onToggleSpeaker} />
        <CallButton icon={<Icon name="phone" className="size-6" />} labelKey="vega.call.end" tone="end" onClick={onEnd} />
      </div>
    </div>
  );
};

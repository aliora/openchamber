import React from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { Button } from '@/components/ui/button';
import { useDurationTickerNow } from '@/hooks/useDurationTicker';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { startCallAudioSession, stopCallAudioSession } from '@/lib/nativeVega';
import { cn } from '@/lib/utils';

import type { VegaMicStatus } from './useVegaSession';

/** A round button that shows its state by icon and colour; the name is a tooltip. */
const CallButton: React.FC<{ icon: IconName; labelKey: I18nKey; pressed?: boolean; disabled?: boolean; tone?: 'muted' | 'off'; onClick: () => void }> = ({ icon, labelKey, pressed, disabled, tone, onClick }) => {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={t(labelKey)}
      title={t(labelKey)}
      className={cn(
        'pointer-events-auto flex size-12 shrink-0 items-center justify-center rounded-full disabled:opacity-60',
        tone === 'muted' && 'bg-[var(--status-error)] text-[var(--status-error-foreground)]',
        tone === 'off' && 'bg-foreground text-background',
        !tone && 'oc-raised-button oc-raised bg-surface-elevated text-foreground',
      )}
    >
      <Icon name={icon} className="size-5" />
    </button>
  );
};

type VegaCallTogglesProps = {
  micStatus: VegaMicStatus;
  callActive: boolean;
  speakerMuted: boolean;
  onPressMic: () => void;
  onToggleSpeaker: () => void;
  /** The cube between the two buttons. */
  children: React.ReactNode;
};

/** One row: the microphone, the cube and the speaker. The first press opens the microphone; during a call it mutes it without ending the call. */
export const VegaCallToggles: React.FC<VegaCallTogglesProps> = ({ micStatus, callActive, speakerMuted, onPressMic, onToggleSpeaker, children }) => {
  const micOn = micStatus === 'on';
  const muted = callActive && micStatus === 'off';
  const micLabel = micOn ? 'vega.call.mute' : muted ? 'vega.state.muted' : 'vega.mic.start';
  return (
    <div className="mx-auto flex w-full max-w-sm items-start gap-2">
      <CallButton
        icon={micOn || micStatus === 'starting' ? 'mic' : 'mic-off'}
        labelKey={micLabel}
        pressed={micOn || muted ? muted : undefined}
        disabled={micStatus === 'starting'}
        tone={muted ? 'muted' : undefined}
        onClick={onPressMic}
      />
      <div className="min-w-0 flex-1">{children}</div>
      <CallButton
        icon={speakerMuted ? 'volume-mute' : 'volume-up'}
        labelKey="vega.call.speaker"
        pressed={!speakerMuted}
        tone={speakerMuted ? 'off' : undefined}
        onClick={onToggleSpeaker}
      />
    </div>
  );
};

/**
 * What takes the composer's place during a call: the call clock and the end button. While mounted it holds the
 * call audio session (on iOS it keeps talking with the screen locked).
 */
export const VegaCallEnd: React.FC<{ onEnd: () => void }> = ({ onEnd }) => {
  const { t } = useI18n();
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
    <div className="flex h-10 items-center justify-center gap-3">
      <span className="typography-meta tabular-nums text-muted-foreground">{clock}</span>
      <Button variant="destructive" className="pointer-events-auto rounded-full" onClick={onEnd}>
        <Icon name="phone" className="size-4" />
        {t('vega.call.end')}
      </Button>
    </div>
  );
};

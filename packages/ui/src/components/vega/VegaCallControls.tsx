import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useDurationTickerNow } from '@/hooks/useDurationTicker';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { startCallAudioSession, stopCallAudioSession } from '@/lib/nativeVega';
import { cn } from '@/lib/utils';

import type { VegaMicStatus } from './useVegaSession';

const CallButton: React.FC<{ icon: React.ReactNode; labelKey: I18nKey; pressed?: boolean; disabled?: boolean; tone?: 'end' | 'muted' | 'off'; onClick: () => void }> = ({ icon, labelKey, pressed, disabled, tone, onClick }) => {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      className="pointer-events-auto flex w-24 flex-col items-center gap-1.5 text-center typography-meta text-foreground disabled:opacity-60"
    >
      <span
        className={cn(
          'flex size-14 items-center justify-center rounded-full',
          tone === 'end' && 'bg-[var(--status-error)] text-[var(--status-error-foreground)]',
          tone === 'muted' && 'bg-[var(--status-error-background)] text-[var(--status-error)]',
          tone === 'off' && 'bg-foreground text-background',
          !tone && 'oc-raised-button oc-raised bg-surface-elevated',
        )}
      >
        {icon}
      </span>
      {t(labelKey)}
    </button>
  );
};

type VegaCallTogglesProps = {
  micStatus: VegaMicStatus;
  callActive: boolean;
  speakerMuted: boolean;
  onPressMic: () => void;
  onToggleSpeaker: () => void;
};

/** The microphone and the speaker. The first press opens the microphone; during a call it mutes it without ending the call. */
export const VegaCallToggles: React.FC<VegaCallTogglesProps> = ({ micStatus, callActive, speakerMuted, onPressMic, onToggleSpeaker }) => {
  const micOn = micStatus === 'on';
  const muted = callActive && micStatus === 'off';
  const micLabel = micOn ? 'vega.call.mute' : muted ? 'vega.state.muted' : 'vega.mic.start';
  return (
    <>
      <CallButton
        icon={<Icon name={muted || micStatus === 'denied' ? 'mic-off' : 'mic'} className="size-6" />}
        labelKey={micLabel}
        pressed={micOn || muted ? muted : undefined}
        disabled={micStatus === 'starting'}
        tone={muted ? 'muted' : undefined}
        onClick={onPressMic}
      />
      <CallButton
        icon={<Icon name={speakerMuted ? 'volume-mute' : 'volume-up'} className="size-6" />}
        labelKey="vega.call.speaker"
        pressed={!speakerMuted}
        tone={speakerMuted ? 'off' : undefined}
        onClick={onToggleSpeaker}
      />
    </>
  );
};

/**
 * The call controls that take the composer's place during a call: the call
 * clock, mute, speaker and end. While mounted they hold the call audio
 * session (on iOS it keeps talking with the screen locked). The conversation
 * stays on screen above them.
 */
export const VegaCallControls: React.FC<VegaCallTogglesProps & { onEnd: () => void }> = ({ onEnd, ...toggles }) => {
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
        <VegaCallToggles {...toggles} />
        <CallButton icon={<Icon name="phone" className="size-6" />} labelKey="vega.call.end" tone="end" onClick={onEnd} />
      </div>
    </div>
  );
};

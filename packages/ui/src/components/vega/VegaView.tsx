import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useHostSessionActions } from '@/components/session/sidebar/hosts/useHostSessionActions';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { useDeviceInfo } from '@/lib/device';
import { useHostsStore } from '@/lib/hosts/hosts-store';
import { useI18n } from '@/lib/i18n';
import { hasNativeVegaScreen, openNativeVegaScreen } from '@/lib/nativeVegaScreen';
import { loadDesktopSettings } from '@/lib/persistence';
import { getClientPlatform } from '@/lib/platform';
import type { VegaGrantMethod, VegaJob, VegaPendingItem } from '@/lib/vega/vega-client';
import { buildVegaPageTemplates } from '@/lib/vega/vega-page-templates';
import { reportVegaCall, VEGA_END_CALL_EVENT } from '@/lib/vega/vega-desktop';
import { clearVegaHistory } from '@/lib/vega/vega-history-api';
import { VEGA_DEFAULTS } from '@/lib/vega/vega-settings';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useUIStore } from '@/stores/useUIStore';

import { VegaApprovalSheet } from './VegaApprovalSheet';
import { VegaAvatar } from './VegaAvatar';
import { VegaCallEnd, VegaCallToggles } from './VegaCallControls';
import { VegaConversation } from './VegaConversation';
import { VegaCubeStatus } from './VegaCubeStatus';
import type { VegaJobActions } from './VegaJobCards';
import { VegaMediaViewer } from './VegaMediaViewer';
import { toDisplayState } from './vega-display';
import { VegaAutoApproveBadge, VegaEngineBadge, VegaStatusPill } from './VegaStatus';
import { useVegaSession, useVegaSessionStore } from './useVegaSession';

const LOCAL_HOST_ID = 'local';

type VegaHeaderInfo = { hostId: string; voice: string; model: string };

const useHeaderInfo = (): VegaHeaderInfo => {
  const [info, setInfo] = React.useState<VegaHeaderInfo>({ hostId: VEGA_DEFAULTS.hostId, voice: VEGA_DEFAULTS.voice, model: VEGA_DEFAULTS.model });
  React.useEffect(() => {
    let cancelled = false;
    void loadDesktopSettings().then((data) => {
      if (cancelled || !data) return;
      setInfo({
        hostId: data.vegaDefaultHostId || VEGA_DEFAULTS.hostId,
        voice: data.vegaVoice || VEGA_DEFAULTS.voice,
        model: data.vegaModel || VEGA_DEFAULTS.model,
      });
    }).catch((error) => {
      console.warn('Failed to load Vega settings:', error);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return info;
};

/** Opens a job's session: on this server directly, on another host through the host opener. */
const useOpenJobSession = (onLeave: () => void) => {
  const { t } = useI18n();
  const { actions } = useHostSessionActions();
  return React.useCallback((target: { hostId: string; hostLabel?: string; sessionId: string }) => {
    if (target.hostId === LOCAL_HOST_ID) {
      onLeave();
      useSessionUIStore.getState().setCurrentSession(target.sessionId);
      return;
    }
    const label = target.hostLabel?.toLowerCase();
    const host = useHostsStore.getState().hosts.find((entry) => (
      entry.descriptor.id === target.hostId || (label !== undefined && entry.descriptor.label.toLowerCase() === label)
    ));
    if (!host) {
      toast.error(t('vega.job.hostMissing', { host: target.hostLabel ?? target.hostId }));
      return;
    }
    onLeave();
    actions.openSessionOn(host.descriptor, target.sessionId, host.snapshot.sessions.get(target.sessionId)?.directory ?? '');
  }, [actions, onLeave, t]);
};

/** Asks first, then deletes the saved conversation on the server; the server tells every client to empty its lines. */
const useClearHistory = (confirm: ReturnType<typeof useConfirmDialog>['confirm']) => {
  const { t } = useI18n();
  return React.useCallback(async () => {
    const confirmed = await confirm({
      title: t('vega.history.confirmTitle'),
      message: t('vega.history.confirmMessage'),
      action: t('vega.history.confirmAction'),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await clearVegaHistory();
      toast.success(t('vega.history.cleared'));
    } catch (error) {
      toast.error(t('vega.history.failed', { error: error instanceof Error ? error.message : String(error) }));
    }
  }, [confirm, t]);
};

const Banner: React.FC<{ tone: 'warning' | 'info'; children: React.ReactNode }> = ({ tone, children }) => (
  <p
    role="status"
    className={tone === 'warning'
      ? 'mx-4 mt-3 rounded-md bg-[var(--status-warning-background)] px-3 py-2 typography-meta text-foreground'
      : 'mx-4 mt-3 rounded-md bg-[var(--status-info-background)] px-3 py-2 typography-meta text-foreground'}
  >
    {children}
  </p>
);

type VegaViewProps = {
  onClose?: () => void;
  onLeave?: () => void;
  callRequested?: boolean;
  onCallRequestHandled?: () => void;
};

const CloseButton: React.FC<{ onClick: () => void }> = ({ onClick }) => {
  const { t } = useI18n();
  return (
    <Button size="icon" variant="ghost" onClick={onClick} aria-label={t('mobile.surface.closeAria')} title={t('mobile.surface.closeAria')}>
      <Icon name="close" className="size-5" />
    </Button>
  );
};

const WebVegaView: React.FC<VegaViewProps> = ({ onClose, onLeave, callRequested, onCallRequestHandled }) => {
  const { t } = useI18n();
  const { isMobile } = useDeviceInfo();
  const session = useVegaSession();
  const connection = useVegaSessionStore((state) => state.connection);
  const voiceState = useVegaSessionStore((state) => state.voiceState);
  const voiceAvailable = useVegaSessionStore((state) => state.voiceAvailable);
  const voiceEngine = useVegaSessionStore((state) => state.voiceEngine);
  const voiceStages = useVegaSessionStore((state) => state.voiceStages);
  const reason = useVegaSessionStore((state) => state.reason);
  const transcript = useVegaSessionStore((state) => state.transcript);
  const jobs = useVegaSessionStore((state) => state.jobs);
  const pending = useVegaSessionStore((state) => state.pending);
  const error = useVegaSessionStore((state) => state.error);
  const failedReply = useVegaSessionStore((state) => state.failedReply);
  const show = useVegaSessionStore((state) => state.show);
  const autoApprove = useVegaSessionStore((state) => state.autoApprove);
  const autoApproveUntil = useVegaSessionStore((state) => state.autoApproveUntil);
  const activity = useVegaSessionStore((state) => state.activity);
  const media = useVegaSessionStore((state) => state.media);
  const canGrant = useVegaSessionStore((state) => state.grantAvailable);
  const header = useHeaderInfo();
  const { confirm, dialog } = useConfirmDialog();
  const clearHistory = useClearHistory(confirm);
  const [draft, setDraft] = React.useState('');
  const [callMode, setCallMode] = React.useState(false);
  const [handledIds, setHandledIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const [approvedItem, setApprovedItem] = React.useState<VegaPendingItem | null>(null);
  const displayState = toDisplayState(connection, voiceState, session.callActive && session.micStatus === 'off');
  const hostLabel = header.hostId === LOCAL_HOST_ID ? t('vega.header.thisServer') : header.hostId;

  const leave = React.useCallback(() => {
    if (onLeave) onLeave();
    else useUIStore.getState().setVegaOpen(false);
  }, [onLeave]);
  const openJobSession = useOpenJobSession(leave);

  React.useEffect(() => {
    if (error) toast.error(error);
  }, [error]);

  const openedShowRef = React.useRef(0);
  React.useEffect(() => {
    if (!show || show.seq === openedShowRef.current) return;
    openedShowRef.current = show.seq;
    const job = useVegaSessionStore.getState().jobs.find((entry) => entry.id === show.jobId);
    openJobSession({ hostId: show.hostId, hostLabel: job?.hostLabel, sessionId: show.sessionId });
  }, [openJobSession, show]);

  const markHandled = React.useCallback((item: VegaPendingItem) => {
    setHandledIds((current) => new Set(current).add(item.id));
  }, []);

  // The server could not save or send the answer: the request still waits, so its card comes back.
  React.useEffect(() => {
    if (!failedReply) return;
    setHandledIds((current) => new Set([...current].filter((id) => id !== failedReply.itemId)));
    setApprovedItem((current) => (current?.id === failedReply.itemId ? null : current));
  }, [failedReply]);

  const approveFromSheet = React.useCallback((item: VegaPendingItem, always: boolean, method: VegaGrantMethod): boolean => {
    const sent = always ? session.approveAlways(item, method) : session.approve(item, 'approve');
    if (!sent) {
      toast.error(t('vega.toast.notConnected'));
      return false;
    }
    markHandled(item);
    setApprovedItem(item);
    return true;
  }, [markHandled, session, t]);

  const denyFromSheet = React.useCallback((item: VegaPendingItem) => {
    if (handledIds.has(item.id)) return;
    markHandled(item);
    if (!session.approve(item, 'deny')) toast.error(t('vega.toast.notConnected'));
  }, [handledIds, markHandled, session, t]);

  const revokeAutoApprove = React.useCallback(async () => {
    const confirmed = await confirm({
      title: t('vega.autoApprove.confirmTitle'),
      message: t('vega.autoApprove.confirmMessage'),
      action: t('vega.autoApprove.confirmAction'),
    });
    if (confirmed && !session.revokeAutoApprove()) toast.error(t('vega.toast.notConnected'));
  }, [confirm, session, t]);

  const jobActions: VegaJobActions = React.useMemo(() => ({
    onOpen: (job: VegaJob) => openJobSession({ hostId: job.hostId, hostLabel: job.hostLabel, sessionId: job.sessionId }),
    onShow: (job: VegaJob) => {
      if (!session.sendText(t('vega.job.showPrompt', { title: job.title }))) toast.error(t('vega.toast.notConnected'));
    },
    onAnswer: (item, answer) => {
      if (!session.answer(item, answer)) toast.error(t('vega.toast.notConnected'));
    },
  }), [openJobSession, session, t]);

  const submitDraft = () => {
    if (!draft.trim()) return;
    if (session.sendText(draft)) setDraft('');
    else toast.error(t('vega.toast.notConnected'));
  };

  const { callActive } = session;
  React.useEffect(() => {
    reportVegaCall(callActive);
  }, [callActive]);
  React.useEffect(() => () => reportVegaCall(false), []);

  const endSessionCall = session.endCall;
  React.useEffect(() => {
    const onEnd = () => {
      setCallMode(false);
      void endSessionCall();
    };
    window.addEventListener(VEGA_END_CALL_EVENT, onEnd);
    return () => window.removeEventListener(VEGA_END_CALL_EVENT, onEnd);
  }, [endSessionCall]);

  const startCall = React.useCallback(() => {
    setCallMode(true);
    if (session.micStatus !== 'on') void session.startMic();
  }, [session]);

  React.useEffect(() => {
    if (!callRequested) return;
    onCallRequestHandled?.();
    startCall();
  }, [callRequested, onCallRequestHandled, startCall]);

  const endCall = () => {
    setCallMode(false);
    return session.endCall();
  };

  // Closing mid-call puts Vega to sleep right away; without it the broker keeps the call open until the client times out.
  // The view closes only after the sleep is sent: unmounting first drops the connection before it goes out.
  const close = async () => {
    try {
      if (callMode || callActive) await endCall();
    } finally {
      if (onClose) onClose();
      else leave();
    }
  };

  const stageNotes = [voiceStages?.hearing?.note, voiceStages?.speech.note].filter(Boolean);
  const offerCall = isMobile || getClientPlatform() === 'ios';
  const sheetItem = approvedItem ?? (pending?.kind === 'permission' && !handledIds.has(pending.id) ? pending : null);
  const avatarLevel = voiceState === 'speaking' ? session.subscribeVoiceLevel : voiceState === 'listening' ? session.subscribeLevel : null;

  const toggles = {
    micStatus: session.micStatus,
    callActive,
    speakerMuted: session.speakerMuted,
    onPressMic: session.pressMic,
    onToggleSpeaker: session.toggleSpeaker,
  };

  return (
    <div className="@container relative flex h-full min-h-0 flex-col">
      <VegaConversation
        transcript={transcript}
        jobs={jobs}
        pending={pending}
        actions={jobActions}
        speaking={voiceState === 'speaking'}
        header={(
          <>
            <header className="relative flex h-12 shrink-0 items-center gap-2 px-2 @md:gap-3 @md:px-3">
              <VegaStatusPill state={displayState} />
              {connection === 'open' && voiceAvailable ? <VegaEngineBadge engine={voiceEngine} stages={voiceStages} /> : null}
              {autoApprove ? <VegaAutoApproveBadge until={autoApproveUntil} onRevoke={() => void revokeAutoApprove()} /> : null}
              <p className="min-w-0 flex-1 truncate typography-meta text-muted-foreground">
                {t('vega.header.host', { host: hostLabel })}
                {voiceEngine === 'gemini' ? (
                  <span className="hidden @xl:inline"> · {t('vega.header.voice', { voice: header.voice })} · {header.model}</span>
                ) : null}
              </p>
              <Button
                size="icon"
                variant="ghost"
                disabled={transcript.length === 0}
                onClick={() => void clearHistory()}
                aria-label={t('vega.history.clear')}
                title={t('vega.history.clear')}
              >
                <Icon name="delete-bin" className="size-4" />
              </Button>
              {offerCall && !callMode ? (
                <Button size="sm" variant="outline" onClick={startCall}>
                  <Icon name="phone" className="size-4" />
                  {t('vega.call.start')}
                </Button>
              ) : null}
              <CloseButton onClick={close} />
            </header>

            {connection !== 'open' ? <Banner tone="info">{t('vega.banner.reconnecting')}</Banner> : null}
            {connection === 'open' && !voiceAvailable ? (
              <Banner tone="warning">{reason ? t('vega.banner.voiceOffReason', { reason }) : t('vega.banner.voiceOff')}</Banner>
            ) : null}
            {connection === 'open' && voiceAvailable && reason ? <Banner tone="info">{reason}</Banner> : null}
            {connection === 'open' && voiceAvailable && stageNotes.length > 0 ? <Banner tone="info">{stageNotes.join(' · ')}</Banner> : null}
            {session.micStatus === 'denied' ? <Banner tone="warning">{t('vega.banner.micDenied')}</Banner> : null}
          </>
        )}
        renderDock={(jumpButton) => (
          <div className="relative mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-[calc(0.75rem+var(--oc-safe-area-bottom,0px))] pt-1">
            <div className="absolute bottom-full end-4">{jumpButton}</div>
            <VegaCallToggles {...toggles}>
              <VegaCubeStatus state={displayState} activity={activity}>
                <VegaAvatar state={displayState} subscribeLevel={avatarLevel} className="size-12" />
              </VegaCubeStatus>
            </VegaCallToggles>
            {callMode ? (
              <VegaCallEnd onEnd={endCall} />
            ) : (
              <form
                className="pointer-events-auto flex items-center gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitDraft();
                }}
              >
                {voiceState === 'speaking' ? (
                  <Button type="button" size="icon" variant="ghost" onClick={session.interrupt} aria-label={t('vega.mic.interrupt')} title={t('vega.mic.interrupt')}>
                    <Icon name="stop" className="size-4" />
                  </Button>
                ) : null}
                <input
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder={t('vega.composer.placeholder')}
                  aria-label={t('vega.composer.placeholder')}
                  className="oc-raised oc-field h-10 min-w-0 flex-1 rounded-lg bg-surface-elevated px-3 typography-ui-label text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                <Button type="submit" size="icon" variant="ghost" disabled={!draft.trim()} aria-label={t('vega.composer.send')}>
                  <Icon name="send-plane-2" className="size-4" />
                </Button>
              </form>
            )}
          </div>
        )}
      />

      <VegaApprovalSheet
        item={sheetItem}
        hostLabelOf={(item) => jobs.find((job) => job.id === item.jobId)?.hostLabel ?? null}
        canAlwaysApprove={canGrant}
        failedReply={failedReply}
        onApprove={approveFromSheet}
        onDeny={denyFromSheet}
        onDone={() => setApprovedItem(null)}
      />
      {media ? <VegaMediaViewer media={media} onClose={session.closeMedia} /> : null}
      {dialog}
    </div>
  );
};

/**
 * The Vega tab on iOS: the call is the native screen, which holds the only broker connection and
 * shows its own approval sheet. The page underneath opens it and nothing else, so it neither
 * connects a second time nor asks for Face ID on the same card.
 */
const NativeVegaShell: React.FC<VegaViewProps> = ({ onClose, onLeave, callRequested, onCallRequestHandled }) => {
  const { t } = useI18n();
  const header = useHeaderInfo();
  const hostLabel = header.hostId === LOCAL_HOST_ID ? t('vega.header.thisServer') : header.hostId;
  const leave = React.useCallback(() => {
    if (onLeave) onLeave();
    else useUIStore.getState().setVegaOpen(false);
  }, [onLeave]);
  const openJobSession = useOpenJobSession(leave);
  const openRef = React.useRef(false);
  const { availableThemes, lightThemeId, darkThemeId } = useThemeSystem();
  const pageTemplates = React.useMemo(
    () => buildVegaPageTemplates(availableThemes, lightThemeId, darkThemeId),
    [availableThemes, darkThemeId, lightThemeId],
  );

  const openCall = React.useCallback(() => {
    if (openRef.current) return;
    openRef.current = true;
    void openNativeVegaScreen({
      hostLabel,
      pageTemplates,
      onClosed: () => {
        openRef.current = false;
        leave();
      },
      onShow: (request) => openJobSession({ hostId: request.hostId, sessionId: request.sessionId }),
    }).catch(() => {
      openRef.current = false;
      toast.error(t('vega.toast.notConnected'));
    });
  }, [hostLabel, leave, openJobSession, pageTemplates, t]);

  React.useEffect(() => {
    openCall();
  }, [openCall]);

  React.useEffect(() => {
    if (!callRequested) return;
    onCallRequestHandled?.();
    openCall();
  }, [callRequested, onCallRequestHandled, openCall]);

  return (
    <div className="relative flex h-full min-h-0 flex-col items-center justify-center gap-6">
      <div className="absolute end-2 top-0 flex h-12 items-center">
        <CloseButton onClick={onClose ?? leave} />
      </div>
      <VegaAvatar state="asleep" subscribeLevel={null} className="size-12" />
      <Button size="sm" variant="outline" onClick={openCall}>
        <Icon name="phone" className="size-4" />
        {t('vega.call.start')}
      </Button>
    </div>
  );
};

/**
 * The Vega tab, one layout at every width: the saved conversation fills the
 * page and runs behind the close button at the top right and, at the bottom,
 * one row with the microphone, a small cube and the speaker over the text
 * field (during a phone call, the clock and the end button). All of it lies on the page's own background,
 * with no panel or tint between the parts. `onClose` is the close button
 * (closing mid-call ends the call first); `onLeave` closes the surface before
 * a session opens. `callRequested` (the iOS "Call Vega" shortcut) opens the
 * call once and is handed back through `onCallRequestHandled`. On iOS the
 * native call screen takes the place of the page.
 */
export const VegaView: React.FC<VegaViewProps> = (props) => (hasNativeVegaScreen() ? <NativeVegaShell {...props} /> : <WebVegaView {...props} />);


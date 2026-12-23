/**
 * The composer's footer row.
 *
 * Desktop lays it out as attachments, the session's host, the Permission menu
 * and the engine account on the left, dictation and send on the right. Mobile
 * keeps the same order on one line. The model and effort controls are the tab
 * on the box's upper edge (ComposerModelBadge). The row is a size container (`composer-footer`):
 * below its width threshold the Permission label collapses to its icon
 * (index.css), the way the model controls collapse theirs.
 *
 * The dictation component is rendered here on desktop only: on mobile it lives
 * at the composer wrapper level so a recording started from the collapsed pill
 * survives the expand.
 */

import type { SourceControlProvider } from '@/lib/api/types';
import React from 'react';

import { ComposerDictation } from '@/components/dictation/ComposerDictation';
import { Icon } from '@/components/icon/Icon';
import type { GuestAttachItem } from '@/hooks/useGuestSurfaces';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/useConfigStore';
import { isVSCodeRuntime } from '@/lib/desktop';
import { isDictationCaptureSupported } from '@/lib/dictation/use-dictation-audio-source';
import { ComposerActionButtons } from './ComposerActionButtons';
import { ComposerAttachmentControls, type ComposerTrackerPicker } from './ComposerAttachmentControls';
import { PermissionAutoAcceptButton } from './PermissionAutoAcceptButton';
import { EnginePermissionControl } from './EnginePermissionControl';
import type { ComposerPermission } from '../state/useComposerPermission';
import type { PermissionMode } from '@/stores/utils/permissionAutoAccept';
import { ComposerHostChip } from './ComposerHostChip';
import { EngineAccountMenu } from './EngineAccountMenu';

const MemoComposerDictation = React.memo(ComposerDictation);

interface ComposerFooterProps {
    isMobile: boolean;
    isVSCode: boolean;
    sessionId: string | null;
    newSessionDraftOpen: boolean;

    radius: string;
    footerPaddingClass: string;
    footerGapClass: string;
    footerIconButtonClass: string;
    iconSizeClass: string;
    sendIconSizeClass: string;
    stopIconSizeClass: string;

    canSend: boolean;
    canAbort: boolean;
    hasContent: boolean;
    permissionMode: PermissionMode;
    isPermissionAutoAcceptInteractive: boolean;
    /** The engine permission mode, or `shield` on a server without engines. */
    composerPermission: ComposerPermission;
    /** The provider whose engine account the footer offers; null offers none. */
    accountProviderId: string | null;
    dictationActive: boolean;

    onOpenSettings?: () => void;
    onPickLocalFiles: () => void;
    onPickMedia?: () => void;
    onOpenGitHubPicker: () => void;
    /** The host the project's issues and change requests come from. */
    repositoryProvider?: SourceControlProvider | null;
    trackerPickers?: readonly ComposerTrackerPicker[];
    attachGuests?: readonly GuestAttachItem[];
    onOpenGuestAttach?: (guestId: string) => void;
    onOpenAttachSheet: () => void;
    onCyclePermissionMode: () => void;
    onPrimaryAction: () => void;
    onAbort: () => void;
    onStartDictation: () => void;
    onDictationInsert: (text: string) => void;
    onDictationInsertAndSend: (text: string) => void;
    onDictationSendStart: () => void;
    onDictationStart: () => void;
    onDictationContentHeightChange: (height: number | null) => void;
    /** Desktop only: the composer box hides its other contents while the overlay is up. */
    onDictationActiveChange?: (active: boolean) => void;
    isBtw?: boolean;
    /** Set while the composer is in "Run in parallel" mode: the primary action launches the run. */
    parallelRun?: { runCount: number; launching: boolean; onLaunch: () => void } | null;
    /** A sent message is held until OpenCode's first connection. */
    waitingForOpenCode: boolean;
}

/** Quiet note beside the send button while a sent message waits for OpenCode to start. */
function OpenCodeStartupNote({ className }: { className?: string }) {
    const { t } = useI18n();
    return (
        <span
            role="status"
            className={cn('min-w-0 truncate self-center typography-micro text-muted-foreground', className)}
            title={t('chat.chatInput.waitingForOpenCodeHint')}
        >
            {t('chat.chatInput.waitingForOpenCode')}
        </span>
    );
}

function ComposerFooterView(props: ComposerFooterProps) {
    const { t } = useI18n();
    const {
        isMobile,
        isVSCode,
        sessionId: currentSessionId,
        newSessionDraftOpen,
        radius: chatInputRadius,
        footerPaddingClass,
        footerGapClass,
        footerIconButtonClass,
        iconSizeClass,
        sendIconSizeClass,
        stopIconSizeClass,
        canSend,
        canAbort,
        hasContent,
        permissionMode,
        isPermissionAutoAcceptInteractive,
        composerPermission,
        accountProviderId,
        dictationActive,
        onOpenSettings,
        onPickLocalFiles,
        onPickMedia,
        onOpenGitHubPicker,
        repositoryProvider,
        trackerPickers,
        attachGuests,
        onOpenGuestAttach,
        onOpenAttachSheet,
        onCyclePermissionMode,
        onPrimaryAction,
        onAbort,
        onStartDictation,
        onDictationInsert,
        onDictationInsertAndSend,
        onDictationSendStart,
        onDictationStart,
        onDictationContentHeightChange,
        onDictationActiveChange,
        isBtw = false,
        parallelRun = null,
        waitingForOpenCode,
    } = props;

    // On a server with engines the engine's mode is the permission control.
    // The BTW composer offers none there: its fork is not a session yet.
    const renderPermissionControl = (withTooltip: boolean) => {
        if (composerPermission.kind === 'shield') {
            return (
                <PermissionAutoAcceptButton
                    footerIconButtonClass={footerIconButtonClass}
                    iconSizeClass={iconSizeClass}
                    isInteractive={isPermissionAutoAcceptInteractive}
                    permissionMode={permissionMode}
                    handlePermissionModeCycle={onCyclePermissionMode}
                    withTooltip={withTooltip}
                />
            );
        }
        if (isBtw) return null;
        return (
            <EnginePermissionControl
                permission={composerPermission}
                isMobile={isMobile}
                heightClass={isMobile ? 'h-8' : isVSCode ? 'h-6' : 'h-8'}
                iconSizeClass={iconSizeClass}
                textClass={isMobile ? 'typography-micro' : 'typography-meta'}
            />
        );
    };

    const accountControl = accountProviderId ? (
        <EngineAccountMenu
            providerId={accountProviderId}
            isMobile={isMobile}
            heightClass={isMobile ? 'h-8' : isVSCode ? 'h-6' : 'h-8'}
            iconSizeClass={iconSizeClass}
            textClass={isMobile ? 'typography-micro' : 'typography-meta'}
        />
    ) : null;

    const dictationEnabled = useConfigStore((state) => state.dictationEnabled);
    const [dictationSupported] = React.useState(() => !isVSCodeRuntime() && isDictationCaptureSupported());
    const showDictation = dictationEnabled && dictationSupported;

    return (
        <div
            className={cn(
                'bg-transparent flex-shrink-0',
                footerPaddingClass,
                '@container/composer-footer',
                isMobile ? 'flex items-center gap-x-1.5' : cn('flex items-center justify-between', footerGapClass)
            )}
            style={{
                borderBottomLeftRadius: chatInputRadius,
                borderBottomRightRadius: chatInputRadius,
            }}
            data-chat-input-footer="true"
            // On the path from the composer box to the desktop dictation
            // overlay (see the .oc-dictation-overlay rule in design-system.css).
            data-dictation-chain={isMobile ? undefined : 'true'}
        >
            {isMobile ? (
                <>
                    <div className="flex w-full items-center justify-between gap-x-1.5">
                        <div className="composer-mobile-actions flex min-w-0 items-center gap-x-2 ps-1">
                            <ComposerAttachmentControls
                                isVSCode={isVSCode}
                                footerIconButtonClass={footerIconButtonClass}
                                iconSizeClass={iconSizeClass}
                                handlePickLocalFiles={onPickLocalFiles}
                                openGitHubPicker={onOpenGitHubPicker}
                                repositoryProvider={repositoryProvider}
                                trackerPickers={trackerPickers}
                                onOpenSettings={isBtw ? undefined : onOpenSettings}
                                onOpenMobileSheet={onOpenAttachSheet}
                                attachGuests={attachGuests}
                                onOpenGuestAttach={onOpenGuestAttach}
                                filesOnly={isBtw}
                            />
                            {newSessionDraftOpen ? null : <ComposerHostChip />}
                            {renderPermissionControl(false)}
                            {accountControl}
                        </div>
                        <div className="flex items-center min-w-0 gap-x-1 justify-end">
                            {waitingForOpenCode ? <OpenCodeStartupNote /> : null}
                            <div className="flex items-center gap-x-1 flex-shrink-0">
                                {!isBtw && showDictation ? <button
                                    type="button"
                                    className={footerIconButtonClass}
                                    // Keep the soft keyboard open (same guard as
                                    // PermissionAutoAcceptButton); the recording
                                    // engine lives in the wrapper-level
                                    // ComposerDictation instance.
                                    onMouseDown={(event) => event.preventDefault()}
                                    onPointerDownCapture={(event) => {
                                        if (event.pointerType === 'touch') {
                                            event.preventDefault();
                                        }
                                    }}
                                    onClick={onStartDictation}
                                    disabled={dictationActive}
                                    title={t('chat.dictation.start')}
                                    aria-label={t('chat.dictation.start')}
                                >
                                    <Icon name="mic" className={cn(iconSizeClass, 'text-current')} />
                                </button> : null}
                                <ComposerActionButtons
                                    isMobile={isMobile}
                                    footerIconButtonClass={footerIconButtonClass}
                                    sendIconSizeClass={sendIconSizeClass}
                                    stopIconSizeClass={stopIconSizeClass}
                                    canSend={canSend}
                                    canAbort={canAbort}
                                    hasContent={hasContent}
                                    currentSessionId={currentSessionId}
                                    newSessionDraftOpen={newSessionDraftOpen}
                                    onPrimaryAction={onPrimaryAction}
                                    onAbort={onAbort}
                                />
                            </div>
                        </div>
                    </div>
                </>
            ) : (
                <>
                    <div className={cn("flex items-center min-w-0", footerGapClass)}>
                        <ComposerAttachmentControls
                            isVSCode={isVSCode}
                            footerIconButtonClass={footerIconButtonClass}
                            iconSizeClass={iconSizeClass}
                            handlePickLocalFiles={onPickLocalFiles}
                            handlePickMedia={onPickMedia}
                            openGitHubPicker={onOpenGitHubPicker}
                            repositoryProvider={repositoryProvider}
                            trackerPickers={trackerPickers}
                            onOpenSettings={isBtw ? undefined : onOpenSettings}
                            attachGuests={attachGuests}
                            onOpenGuestAttach={onOpenGuestAttach}
                            filesOnly={isBtw}
                        />
                        {newSessionDraftOpen ? null : <ComposerHostChip />}
                        {renderPermissionControl(true)}
                        {accountControl}
                    </div>
                    <div className={cn('flex items-center flex-1 justify-end', footerGapClass, 'md:gap-x-3')} data-dictation-chain="true">
                        {waitingForOpenCode ? <OpenCodeStartupNote className="flex-shrink-0" /> : null}
                        {!isBtw ? <MemoComposerDictation
                            radius={chatInputRadius}
                            isMobile={isMobile}
                            footerIconButtonClass={footerIconButtonClass}
                            footerPaddingClass={footerPaddingClass}
                            iconSizeClass={iconSizeClass}
                            sendIconSizeClass={sendIconSizeClass}
                            onInsert={onDictationInsert}
                            onInsertAndSend={onDictationInsertAndSend}
                            onSendStart={onDictationSendStart}
                            onStart={onDictationStart}
                            onContentHeightChange={onDictationContentHeightChange}
                            onActiveChange={onDictationActiveChange}
                        /> : null}
                        {parallelRun ? (
                            // Parallel mode keeps the ordinary send button: the strip above
                            // already shows how many runs start, and submitting the form
                            // launches them (ChatInput routes the submit to the run).
                            <ComposerActionButtons
                                isMobile={isMobile}
                                footerIconButtonClass={footerIconButtonClass}
                                sendIconSizeClass={sendIconSizeClass}
                                stopIconSizeClass={stopIconSizeClass}
                                canSend={canSend && parallelRun.runCount >= 2 && !parallelRun.launching}
                                canAbort={false}
                                hasContent={hasContent}
                                currentSessionId={currentSessionId}
                                newSessionDraftOpen={newSessionDraftOpen}
                                onPrimaryAction={parallelRun.onLaunch}
                                onAbort={onAbort}
                                sendLabel={t('chat.parallel.runAria', { count: parallelRun.runCount })}
                            />
                        ) : <ComposerActionButtons
                            isMobile={isMobile}
                            footerIconButtonClass={footerIconButtonClass}
                            sendIconSizeClass={sendIconSizeClass}
                            stopIconSizeClass={stopIconSizeClass}
                            canSend={canSend}
                            canAbort={canAbort}
                            hasContent={hasContent}
                            currentSessionId={currentSessionId}
                            newSessionDraftOpen={newSessionDraftOpen}
                            onPrimaryAction={onPrimaryAction}
                            onAbort={onAbort}
                        />}
                    </div>
                </>
            )}
        </div>
    );
}

/** Memoized: the composer re-renders on every keystroke, and nothing here depends on the draft text. */
export const ComposerFooter = React.memo(ComposerFooterView);

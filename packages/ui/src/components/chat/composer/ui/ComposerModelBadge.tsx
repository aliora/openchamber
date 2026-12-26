/**
 * The tab on the composer box's upper-left edge (.oc-composer-notch in
 * design-system.css): the model and effort pickers. With a mouse only the
 * model shows at rest, and the effort unfolds beside it (see .oc-fold).
 *
 * While the column's session works, the same tab becomes the status badge:
 * a tone rises behind the controls, the model's
 * logo comes alive and the live status unrolls after them. The status comes
 * last so no picker moves when a turn starts or its status text changes; all
 * of them stay clickable throughout.
 *
 * Mounted, it takes the status over from the chip that floats above the
 * composer (ChatContainer), which then shows only where no badge is.
 */

import React from 'react';

import { LAYOUT_ANIMATION_EASING, LAYOUT_ANIMATION_MS, prefersReducedMotion } from '@/lib/layoutAnimation';
import { cn } from '@/lib/utils';
import { useChatSessionSelection } from '../../chatColumnSession';
import { BackgroundWorkButton } from '../../components/BackgroundWorkButton';
import { WorkingPlaceholder } from '../../message/parts/WorkingPlaceholder';
import { getWorkingPersona } from '../../message/parts/workingPersona';
import { useWorkingStatusProps } from '../../useWorkingStatusProps';
import { ComposerStatusHostContext } from '../state/composerStatusHost';

const DETAILS_PEEK_MS = 1600;

interface ComposerModelBadgeProps {
    /** The model the pickers show, which the next message runs on. */
    providerId: string | null | undefined;
    modelId: string | null | undefined;
    /** The picker that unfolds beside the model. */
    details?: React.ReactNode;
    /** The value `details` shows. A change made elsewhere, such as by shortcut, unfolds it for a moment. */
    detailsValue?: string;
    children: React.ReactNode;
}

export const ComposerModelBadge: React.FC<ComposerModelBadgeProps> = ({ providerId, modelId, details, detailsValue, children }) => {
    const { sessionId } = useChatSessionSelection();
    const status = useWorkingStatusProps();
    const setStatusHosted = React.useContext(ComposerStatusHostContext);
    const working = status.isWorking && !status.abortActive;

    // Outlives the turn by the exit animation.
    const [present, setPresent] = React.useState(working);
    if (working && !present) setPresent(true);

    const rootRef = React.useRef<HTMLDivElement>(null);
    const surfaceRef = React.useRef<HTMLSpanElement>(null);
    const statusRef = React.useRef<HTMLDivElement>(null);
    const previousRef = React.useRef({ working, sessionId });
    const turnStartedRef = React.useRef(false);
    const narrowingRef = React.useRef<Animation | null>(null);

    const [peeking, setPeeking] = React.useState(false);
    const peekedRef = React.useRef({ detailsValue, sessionId });
    React.useEffect(() => {
        const previous = peekedRef.current;
        peekedRef.current = { detailsValue, sessionId };
        if (previous.sessionId !== sessionId || !previous.detailsValue || previous.detailsValue === detailsValue) return;
        setPeeking(true);
        const timer = setTimeout(() => setPeeking(false), DETAILS_PEEK_MS);
        return () => {
            clearTimeout(timer);
            setPeeking(false);
        };
    }, [detailsValue, sessionId]);

    React.useLayoutEffect(() => {
        setStatusHosted(true);
        return () => setStatusHosted(false);
    }, [setStatusHosted]);

    React.useLayoutEffect(() => {
        const previous = previousRef.current;
        previousRef.current = { working, sessionId };
        if (previous.working === working) return;
        // Another session came on screen; its status is not a change to show.
        const switchedSession = previous.sessionId !== null && previous.sessionId !== sessionId;
        turnStartedRef.current = working && !switchedSession;
        const statusNode = statusRef.current;
        if (switchedSession || prefersReducedMotion() || !statusNode) {
            if (!working) setPresent(false);
            return;
        }
        const timing = { duration: LAYOUT_ANIMATION_MS, easing: LAYOUT_ANIMATION_EASING };
        const drift = getComputedStyle(statusNode).direction === 'rtl' ? 8 : -8;
        const hidden = { opacity: 0, transform: `translateX(${drift}px)` };
        const shown = { opacity: 1, transform: 'none' };
        if (working) {
            const entrance = statusNode.animate([hidden, shown], { ...timing, fill: 'backwards' });
            return () => entrance.cancel();
        }
        const exit = statusNode.animate([shown, hidden], { ...timing, fill: 'forwards' });
        const root = rootRef.current;
        const surface = surfaceRef.current;
        if (root) {
            const width = root.offsetWidth;
            narrowingRef.current = surface?.animate([{ width: `${width}px` }, { width: `${width - statusNode.offsetWidth}px` }], { ...timing, fill: 'forwards' }) ?? null;
        }
        exit.onfinish = () => setPresent(false);
        return () => {
            exit.cancel();
            surface?.getAnimations().forEach((animation) => animation.cancel());
        };
    }, [sessionId, working]);

    // The exit holds the narrowed width until the status is gone; then the
    // tab follows its content again.
    React.useLayoutEffect(() => {
        if (!present) narrowingRef.current?.cancel();
    }, [present]);

    // The tab's surface follows the badge's width instead of jumping to it. It
    // is out of flow, so its width lays out nothing else; a scale would squash
    // its corners.
    React.useLayoutEffect(() => {
        const root = rootRef.current;
        if (!root || !working || !globalThis.ResizeObserver) return;
        // Mounted into a running turn (the phone composer folding, another
        // session on screen), the surface is already open.
        const opening = turnStartedRef.current;
        turnStartedRef.current = false;
        let width = root.offsetWidth - (opening ? statusRef.current?.offsetWidth ?? 0 : 0);
        const observer = new ResizeObserver(() => {
            const next = root.offsetWidth;
            const surface = surfaceRef.current;
            if (next === width || !surface) return;
            const from = surface.getAnimations().length > 0 ? surface.offsetWidth : width;
            width = next;
            if (prefersReducedMotion()) return;
            // The unfolding picker already moves the width frame by frame.
            if (root.querySelector('.oc-fold')?.getAnimations().length) {
                surface.getAnimations().forEach((animation) => animation.cancel());
                return;
            }
            surface.animate([{ width: `${from}px` }, { width: `${next}px` }], { duration: LAYOUT_ANIMATION_MS, easing: LAYOUT_ANIMATION_EASING });
        });
        observer.observe(root);
        return () => observer.disconnect();
    }, [working]);

    const picksRunningModel = status.providerId === providerId && status.modelId === modelId;

    return (
        <div
            ref={rootRef}
            className={cn('oc-model-badge relative isolate flex h-8 w-max min-w-0 max-w-full items-center px-2.5 pointer-coarse:h-10', present && 'oc-working')}
            data-persona={present ? getWorkingPersona(providerId, modelId) : undefined}
            data-composer-model-badge={working ? 'working' : 'idle'}
        >
            <span ref={surfaceRef} className="oc-composer-notch pointer-events-none absolute inset-y-0 start-0 -z-10 w-full" aria-hidden="true">
                <span
                    className={cn(
                        'oc-tile-inset absolute inset-1 rounded-full [corner-shape:round] transition-opacity duration-200 motion-reduce:transition-none',
                        working ? 'opacity-100' : 'opacity-0',
                    )}
                />
            </span>
            <div className="oc-fold-host flex min-w-0 items-center" data-peeking={peeking ? 'true' : undefined}>
                {children}
                {details ? (
                    <div className="oc-fold">
                        <div className="flex min-w-0 overflow-hidden ps-2.5">{details}</div>
                    </div>
                ) : null}
            </div>
            {present ? (
                <div ref={statusRef} className="flex min-w-0 shrink-[100] items-center whitespace-nowrap ps-2">
                    {/* The text ends early while it has 4rem or more. With less
                        it wraps past the zero-width strut, out of the clipped
                        line, rather than leaving a letter or two. */}
                    <div className="flex h-7 min-w-0 flex-wrap overflow-hidden">
                        <span className="h-7 w-0" aria-hidden="true" />
                        <div className="flex h-7 min-w-16 flex-[1_1_4rem] items-center overflow-hidden">
                            <WorkingPlaceholder
                                key={sessionId ?? 'no-session'}
                                isWorking
                                statusText={status.statusText}
                                isGenericStatus={status.isGenericStatus}
                                isWaitingForPermission={status.isWaitingForPermission}
                                retryInfo={status.retryInfo}
                                // The picker beside it names the model, unless the
                                // user already picked another for the next message.
                                modelName={picksRunningModel ? null : status.modelName}
                                modelId={status.modelId}
                                providerId={status.providerId}
                                showLogo={false}
                            />
                        </div>
                    </div>
                    {status.onBackground ? <BackgroundWorkButton onClick={status.onBackground} className="-me-1 ms-1 h-6 w-6" /> : null}
                </div>
            ) : null}
        </div>
    );
};

/**
 * What a follow-up written during a running turn does: the follow-up setting,
 * held to 'queue' where the engine cannot take a prompt into its running turn.
 * Codex and Antigravity only run it after that turn, out of the queue's reach
 * and dropped by Stop; Claude Code and OpenCode steer.
 */

import { useConfigStore } from '@/stores/useConfigStore';
import { useEngineControlsStore } from '@/stores/useEngineControlsStore';
import { useMessageQueueStore, type FollowUpBehavior } from '@/stores/messageQueueStore';
import { useChatSessionSelection } from '../../chatColumnSession';

const ENGINES_WITHOUT_STEER: ReadonlySet<string> = new Set(['codex', 'antigravity']);

export const useFollowUpBehavior = (): FollowUpBehavior => {
    const configured = useMessageQueueStore((state) => state.followUpBehavior);
    const { sessionId } = useChatSessionSelection();
    const providerId = useConfigStore((state) => state.currentProviderId);
    // The running turn is the session's engine's; a model picked from another
    // engine meanwhile cannot join it either.
    const cannotSteer = useEngineControlsStore((state) => [
        sessionId ? state.sessions.get(sessionId)?.engine : undefined,
        state.catalog?.engines.find((entry) => entry.providerID === providerId)?.engine,
    ].some((engine) => engine !== undefined && ENGINES_WITHOUT_STEER.has(engine)));
    return cannotSteer ? 'queue' : configured;
};

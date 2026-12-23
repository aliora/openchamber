import React from 'react';

import { useAssistantStatus } from '@/hooks/useAssistantStatus';
import { useBackgroundSessionWork } from '@/hooks/useBackgroundSessionWork';
import { useKeybind } from '@/hooks/useKeybind';
import { getProviderModelDisplayName } from '@/lib/modelDisplay';
import { useConfigStore } from '@/stores/useConfigStore';

/** The live status of the column's session, as the status chip and the composer's model badge show it. */
export const useWorkingStatusProps = () => {
    const { activeModel, working } = useAssistantStatus();
    const providers = useConfigStore((state) => state.providers);
    const backgroundWork = useBackgroundSessionWork();

    // The shortcut lives with the status that knows whether anything can go
    // to the background; otherwise it yields the key.
    useKeybind('background_session_work', () => {
        if (!working.canBackground) return false;
        backgroundWork();
    });

    const modelName = React.useMemo(() => {
        if (!activeModel) {
            return null;
        }
        const provider = providers.length > 0
            ? providers.find((candidate) => candidate.id === activeModel.providerId)
            : undefined;
        return getProviderModelDisplayName(provider, activeModel.modelId) || null;
    }, [activeModel, providers]);

    return {
        isWorking: working.isWorking,
        statusText: working.statusText,
        isGenericStatus: working.isGenericStatus,
        isWaitingForPermission: working.isWaitingForPermission,
        abortActive: working.abortActive,
        retryInfo: working.retryInfo,
        modelName,
        modelId: activeModel?.modelId ?? null,
        providerId: activeModel?.providerId ?? null,
        onBackground: working.canBackground ? backgroundWork : undefined,
    };
};

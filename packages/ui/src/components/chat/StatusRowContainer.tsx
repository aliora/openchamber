import React from 'react';

import { useConfigStore } from '@/stores/useConfigStore';
import { StatusRow } from './StatusRow';
import { useWorkingStatusProps } from './useWorkingStatusProps';

/**
 * Status row wrapper.
 * Uses the dedicated assistant status hook so the row keeps accurate live activity
 * labels while still limiting subscriptions to the active assistant message.
 */
export const StatusRowContainer: React.FC = React.memo(() => {
    const status = useWorkingStatusProps();
    const currentAgentName = useConfigStore((state) => state.currentAgentName);

    return <StatusRow {...status} agentName={currentAgentName} />;
});

StatusRowContainer.displayName = 'StatusRowContainer';

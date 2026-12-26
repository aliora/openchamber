import React, { act } from 'react';
import { Window } from 'happy-dom';
import { describe, expect, test } from 'bun:test';
import { createRoot } from 'react-dom/client';

import { useConfigStore } from '@/stores/useConfigStore';
import { useEngineControlsStore } from '@/stores/useEngineControlsStore';
import { useMessageQueueStore, type FollowUpBehavior } from '@/stores/messageQueueStore';
import { ChatColumnSessionContext } from '../../chatColumnSession';
import { useFollowUpBehavior } from './useFollowUpBehavior';

const behaviorFor = async (engine: string, configured: FollowUpBehavior) => {
    const win = new Window({ url: 'http://localhost' });
    const values = { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true };
    const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, value });
    useMessageQueueStore.setState({ followUpBehavior: configured });
    useConfigStore.setState({ currentProviderId: '' });
    useEngineControlsStore.setState({ sessions: new Map([['session-1', { engine, permissionMode: 'default' }]]) });
    const seen: FollowUpBehavior[] = [];
    const Probe = () => {
        seen.push(useFollowUpBehavior());
        return null;
    };
    const root = createRoot(document.createElement('div'));
    try {
        await act(async () => root.render(
            <ChatColumnSessionContext.Provider value={{ sessionId: 'session-1', directory: '/fixture' }}>
                <Probe />
            </ChatColumnSessionContext.Provider>,
        ));
        return seen.at(-1);
    } finally {
        await act(async () => root.unmount());
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
};

describe('useFollowUpBehavior', () => {
    test('steers where the engine takes a prompt into its running turn', async () => {
        expect(await behaviorFor('claude', 'steer')).toBe('steer');
        expect(await behaviorFor('claude', 'queue')).toBe('queue');
    });

    test('queues for an engine that cannot, whatever the setting says', async () => {
        expect(await behaviorFor('codex', 'steer')).toBe('queue');
        expect(await behaviorFor('antigravity', 'steer')).toBe('queue');
    });
});

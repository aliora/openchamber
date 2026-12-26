import { afterEach, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { resolveHost } from '@/lib/hosts/runtime/host-bindings';
import { changeEngineAccount, changeSessionEngineAccount, notifyEngineAccountsChanged, setDraftEngineAccount } from '@/lib/engineAccounts';
import { useConfigStore } from '@/stores/useConfigStore';
import { useEngineControlsStore } from '@/stores/useEngineControlsStore';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { readGenerationScope, useSessionQuotaScope } from './useSessionEngineAccount';

const sessionId = useSessionUIStore.getState().currentSessionId;
const providerId = useConfigStore.getState().currentProviderId;
const catalog = useEngineControlsStore.getState().catalog;

afterEach(() => {
  setDraftEngineAccount('claude', null);
  useSessionUIStore.setState({ currentSessionId: sessionId });
  useConfigStore.setState({ currentProviderId: providerId });
  useEngineControlsStore.setState({ catalog });
  useQuotaStore.getState().resetForRuntimeSwitch();
});

test('a generation runs for the open session, else for the account a draft picked, else for the host default', () => {
  useEngineControlsStore.setState({ catalog: { defaultEngine: 'claude', engines: [{ engine: 'claude', providerID: 'claude-provider', defaultPermissionMode: 'ask', permissionModes: [], defaultEffort: null }] } });
  useConfigStore.setState({ currentProviderId: 'claude-provider' });
  useSessionUIStore.setState({ currentSessionId: 'ses_work' });
  setDraftEngineAccount('claude', 'acc-personal');
  expect(readGenerationScope()).toEqual({ sessionID: 'ses_work' });
  useSessionUIStore.setState({ currentSessionId: null });
  expect(readGenerationScope()).toEqual({ account: 'claude:acc-personal' });
  setDraftEngineAccount('claude', null);
  expect(readGenerationScope()).toEqual({});
});

test('switching the host default or session account updates the Claude quota scope and refetches usage', async () => {
  const dom = installHookTestDom();
  const root = createRoot(dom.container);
  const host = resolveHost();
  let defaultAccountId = 'default';
  let sessionAccountId = 'default';
  const quotaCalls: string[] = [];

  let mountedRoot: ReturnType<typeof createRoot> | null = root;
  const network = spyOn(host.transport, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://runtime.test');
    const query = (init as { query?: Record<string, string | undefined> } | undefined)?.query;
    const queryAccountId = query?.accountId ?? url.searchParams.get('accountId') ?? undefined;
    if (queryAccountId) url.searchParams.set('accountId', queryAccountId);
    if (url.pathname === '/api/engines/claude/accounts/work/default' && init?.method === 'POST') {
      defaultAccountId = 'work';
      return Response.json({ data: { id: 'work', label: 'Work', isDefault: true } });
    }
    if (url.pathname === '/api/session/ses_1/account' && init?.method === 'POST') {
      sessionAccountId = JSON.parse(String(init.body)).accountId;
      return Response.json({ data: { engine: 'claude', accountId: sessionAccountId, accountLabel: 'Work' } });
    }
    if (url.pathname === '/api/session/ses_1') {
      return Response.json({ data: { engine: 'claude', accountId: sessionAccountId, accountLabel: sessionAccountId === 'work' ? 'Work' : 'Default' } });
    }
    if (url.pathname === '/api/quota/claude') {
      const requested = queryAccountId ?? defaultAccountId;
      quotaCalls.push(`${url.pathname}${url.search}`);
      const usedPercent = requested === 'work' ? 12 : 99;
      return Response.json({
        providerId: 'claude',
        providerName: 'Claude',
        ok: true,
        configured: true,
        accountId: requested,
        usage: { windows: { '7d': { usedPercent, remainingPercent: 100 - usedPercent, windowSeconds: 604800, resetAfterSeconds: 60, resetAt: 1000, resetAtFormatted: '5:00 PM', resetAfterFormatted: '5:00 PM' } } },
        fetchedAt: Date.now(),
      });
    }
    return Response.json({ providerId: url.pathname.split('/').pop(), providerName: 'Other', ok: false, configured: false, usage: null, fetchedAt: Date.now() });
  });

  const ScopeProbe = () => {
    useSessionQuotaScope();
    return null;
  };

  try {
    useQuotaStore.setState({ dropdownProviderIds: ['claude'] });
    useSessionUIStore.setState({ currentSessionId: null });
    await act(async () => {
      await useQuotaStore.getState().fetchProviderQuota('claude');
    });
    expect(useQuotaStore.getState().results.find((entry) => entry.providerId === 'claude')?.accountId).toBe('default');

    await act(async () => root.render(React.createElement(ScopeProbe)));
    quotaCalls.length = 0;

    await act(async () => {
      await host.run(() => changeEngineAccount('claude', 'default', 'work'));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(quotaCalls).toEqual(['/api/quota/claude']);
    expect(useQuotaStore.getState().results.find((entry) => entry.providerId === 'claude')?.accountId).toBe('work');
    expect(useQuotaStore.getState().results.find((entry) => entry.providerId === 'claude')?.usage?.windows['7d']?.usedPercent).toBe(12);

    quotaCalls.length = 0;
    await act(async () => {
      useSessionUIStore.setState({ currentSessionId: 'ses_1' });
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(quotaCalls).toEqual(['/api/quota/claude?accountId=default']);
    expect(useQuotaStore.getState().results.find((entry) => entry.providerId === 'claude')?.accountId).toBe('default');

    quotaCalls.length = 0;
    await act(async () => {
      await host.run(() => changeSessionEngineAccount('ses_1', 'work'));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(quotaCalls).toEqual(['/api/quota/claude?accountId=work']);
    expect(useQuotaStore.getState().results.find((entry) => entry.providerId === 'claude')?.accountId).toBe('work');

    await act(async () => root.unmount());
    mountedRoot = null;
    expect(useQuotaStore.getState().accountScopes).toEqual({});

    defaultAccountId = 'default';
    host.run(notifyEngineAccountsChanged);
    quotaCalls.length = 0;
    useSessionUIStore.setState({ currentSessionId: null });
    const remounted = createRoot(dom.container);
    mountedRoot = remounted;
    await act(async () => {
      remounted.render(React.createElement(ScopeProbe));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(quotaCalls).toEqual(['/api/quota/claude']);
    expect(useQuotaStore.getState().results.find((entry) => entry.providerId === 'claude')?.accountId).toBe('default');
    await act(async () => remounted.unmount());
    mountedRoot = null;
  } finally {
    if (mountedRoot) await act(async () => mountedRoot?.unmount());
    network.mockRestore();
    dom.restore();
  }
});

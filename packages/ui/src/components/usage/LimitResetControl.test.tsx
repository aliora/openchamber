import { afterAll, afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import type { Root } from 'react-dom/client';
import { Window } from 'happy-dom';
import type { LimitReset } from '@/types';

const dom = new Window({ url: 'http://localhost' });
const originals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: dom, document: dom.document, navigator: dom.navigator,
  Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node,
  Event: dom.Event, MouseEvent: dom.MouseEvent, KeyboardEvent: dom.KeyboardEvent,
  MutationObserver: dom.MutationObserver, ResizeObserver: dom.ResizeObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

// These read the DOM globals while they load.
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useQuotaStore } = await import('@/stores/useQuotaStore');
const { LimitResetControl } = await import('./LimitResetControl');

const RESET: LimitReset = { grantId: 'reset-1', expiresAt: Date.now() + 86_400_000, weeklyResetsAt: Date.now() + 43_200_000 };

let root: Root;
let opened: string[];
let openPage: (url: string) => Promise<void>;
let refreshed: string[];
const { fetchProviderQuota } = useQuotaStore.getState();

beforeEach(() => {
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  opened = [];
  refreshed = [];
  openPage = async (url) => { opened.push(url); };
  Object.assign(window, { __OPENCHAMBER_DESKTOP__: { openExternal: (url: string) => openPage(url) } });
  useQuotaStore.setState({ fetchProviderQuota: async (providerId) => { refreshed.push(providerId); return true; } });
});
afterEach(async () => { await act(async () => root.unmount()); });
afterAll(async () => {
  useQuotaStore.setState({ fetchProviderQuota });
  await dom.happyDOM.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const render = (limitReset: LimitReset | null) => act(async () => root.render(
  <I18nProvider>
    <LimitResetControl accountName="Claude (Work)" limitReset={limitReset}>
      {(row) => <div data-row><span>{row.label}</span><span>{row.note}</span><button type="button" onClick={row.onAction}>{row.actionLabel}</button></div>}
    </LimitResetControl>
  </I18nProvider>,
));
const rowText = () => document.querySelector('[data-row]')?.textContent ?? '';
const press = (label: string, detail = 1) => act(async () => {
  const button = [...document.querySelectorAll('button')].find((entry) => entry.textContent === label);
  if (!button) throw new Error(`No button ${label}`);
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, detail }));
});

test('without a usable reset the row is a plain link that claims none', async () => {
  for (const limitReset of [null, { ...RESET, expiresAt: Date.now() - 1 }]) {
    await render(limitReset);
    expect(rowText()).toContain('Limit reset');
    expect(rowText()).not.toContain('Full reset');
  }
  await press('Reset page');
  expect(opened).toEqual(['https://clau.de/reset']);
});

test('the page opens only after the second confirmation, then usage is read again on return', async () => {
  await render(RESET);
  expect(rowText()).toContain('Full reset');
  await press('Reset');
  expect(document.body.textContent).toContain('Claude (Work) has one full reset');
  expect(document.body.textContent).toContain('The weekly limit renews on its own on');
  await press('Continue');
  await press('Back');
  await press('Continue');
  expect(opened).toEqual([]);
  await press('Open reset page');
  expect(opened).toEqual(['https://clau.de/reset']);
  expect(refreshed).toEqual([]);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); window.dispatchEvent(new window.Event('focus')); });
  expect(refreshed).toEqual(['claude']);
});

test('a double click neither skips the confirmation nor opens the page twice', async () => {
  let finish = () => {};
  openPage = (url) => { opened.push(url); return new Promise((resolve) => { finish = resolve; }); };
  await render(RESET);
  await press('Reset');
  await press('Continue');
  await press('Open reset page', 2);
  expect(opened).toEqual([]);
  await press('Open reset page');
  await press('Open reset page');
  expect(opened).toHaveLength(1);
  await act(async () => finish());
});

test('a page that does not open says so and can be tried again', async () => {
  openPage = async () => { throw new Error('blocked'); };
  const popup = spyOn(window, 'open').mockImplementation(() => { throw new Error('blocked'); });
  await render(RESET);
  await press('Reset');
  await press('Continue');
  await press('Open reset page');
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('The page did not open. Try again.');
  openPage = async (url) => { opened.push(url); };
  await press('Open reset page');
  expect(opened).toHaveLength(1);
  popup.mockRestore();
});

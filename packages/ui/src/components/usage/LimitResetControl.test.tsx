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

const RESET: LimitReset = { grantId: 'reset-1', kind: 'full', status: 'ready', expiresAt: Date.now() + 86_400_000, weeklyResetsAt: Date.now() + 43_200_000 };

let root: Root;
let opened: string[];
let openPage: (url: string) => Promise<void>;
let refreshed: string[];
let sent: { url: string; body: unknown }[];
let answer: () => Promise<Response>;
let network: ReturnType<typeof mockNetwork>;
const mockNetwork = () => spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
  sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
  return answer();
});
const outcome = (body: { outcome: string; reason?: string }) => async () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const { fetchProviderQuota } = useQuotaStore.getState();

beforeEach(() => {
  const container = document.createElement('div');
  document.body.replaceChildren(container);
  root = createRoot(container);
  opened = [];
  refreshed = [];
  sent = [];
  answer = outcome({ outcome: 'reset' });
  network = mockNetwork();
  openPage = async (url) => { opened.push(url); };
  Object.assign(window, { __OPENCHAMBER_DESKTOP__: { openExternal: (url: string) => openPage(url) } });
  useQuotaStore.setState({ fetchProviderQuota: async (providerId) => { refreshed.push(providerId); return true; } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  network.mockRestore();
});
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
    <LimitResetControl accountName="Claude (Work)" accountId="work" limitReset={limitReset}>
      {(row) => <div data-row><span>{row.label}</span><span>{row.note}</span><button type="button" onClick={row.onAction}>{row.actionLabel}</button></div>}
    </LimitResetControl>
  </I18nProvider>,
));
const rowText = () => document.querySelector('[data-row]')?.textContent ?? '';
const press = (label: string, detail = 1) => act(async () => {
  const scope = document.querySelector('[role="dialog"]') ?? document;
  const button = [...scope.querySelectorAll('button')].find((entry) => entry.textContent === label);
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

const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? '';
const confirmTwice = async () => {
  await press('Reset');
  await press('Continue');
  await press('Reset');
};

test('one request leaves after the second confirmation, then usage is read again', async () => {
  await render(RESET);
  expect(rowText()).toContain('Full reset');
  await press('Reset');
  expect(dialogText()).toContain('It uses one limit reset of Claude (Work)');
  expect(dialogText()).toContain('Renews the 5-hour limit and the weekly limits.');
  expect(dialogText()).toContain('The weekly limit renews on its own on');
  await press('Continue');
  await press('Back');
  await press('Continue');
  expect(sent).toEqual([]);
  await press('Reset');
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toContain('/api/quota/claude/limit-reset');
  expect(sent[0].body).toEqual({ accountId: 'work', grantId: 'reset-1' });
  expect(refreshed).toEqual(['claude']);
  expect(opened).toEqual([]);
});

test('the window says what this reset renews', async () => {
  for (const [kind, text] of [
    ['session', 'Renews only the 5-hour limit.'],
    ['weekly', 'Renews only the weekly limit.'],
    ['fable', "Gives back this week's Fable usage"],
  ] as const) {
    await render({ ...RESET, kind });
    await press('Reset');
    expect(dialogText()).toContain(text);
    await press('Cancel');
  }
});

test('a double click neither skips the confirmation nor sends twice', async () => {
  let finish = () => {};
  answer = () => new Promise((resolve) => { finish = () => void outcome({ outcome: 'reset' })().then(resolve); });
  await render(RESET);
  await press('Reset');
  await press('Continue');
  await press('Reset', 2);
  expect(sent).toEqual([]);
  await press('Reset');
  await press('Resetting...');
  await act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(dialogText()).toContain('Resetting...');
  expect(sent).toHaveLength(1);
  await act(async () => finish());
});

test('a reset that cannot be used now offers only the page', async () => {
  for (const [status, note] of [
    ['needsLimit', 'works once you reach a limit'],
    ['blocked', 'not usable right now'],
    ['unconfirmed', 'result unclear, check claude.ai'],
    ['page', 'until'],
  ] as const) {
    await render({ ...RESET, status });
    expect(rowText()).toContain(note);
    await press('Reset page');
  }
  expect(opened).toHaveLength(4);
  expect(sent).toEqual([]);
});

test('a refusal says so and offers the reset page', async () => {
  answer = outcome({ outcome: 'refused', reason: 'rejected' });
  await render(RESET);
  await confirmTwice();
  expect(dialogText()).toContain('was not used up');
  await press('Open reset page');
  expect(opened).toEqual(['https://clau.de/reset']);
  await act(async () => { window.dispatchEvent(new window.Event('focus')); window.dispatchEvent(new window.Event('focus')); });
  expect(refreshed).toEqual(['claude', 'claude']);
});

test('no clear answer warns that the reset may be spent and never sends again', async () => {
  const unclearAnswers: (typeof answer)[] = [
    async () => { throw new Error('offline'); },
    async () => new Response('{}', { status: 500 }),
    outcome({ outcome: 'unconfirmed' }),
  ];
  for (const unclear of unclearAnswers) {
    sent = [];
    answer = unclear;
    await render(RESET);
    await confirmTwice();
    expect(dialogText()).toContain('The result is unclear');
    expect(dialogText()).toContain('OpenChamber will not send it again.');
    expect(sent).toHaveLength(1);
    await press('Close');
  }
});

test('a page that does not open says so and can be tried again', async () => {
  answer = outcome({ outcome: 'refused' });
  openPage = async () => { throw new Error('blocked'); };
  const popup = spyOn(window, 'open').mockImplementation(() => { throw new Error('blocked'); });
  await render(RESET);
  await confirmTwice();
  await press('Open reset page');
  expect(dialogText()).toContain('The page did not open. Try again.');
  openPage = async (url) => { opened.push(url); };
  await press('Open reset page');
  expect(opened).toHaveLength(1);
  popup.mockRestore();
});

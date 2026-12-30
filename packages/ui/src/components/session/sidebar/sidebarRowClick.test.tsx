import React, { act } from 'react';
import { Window } from 'happy-dom';
import { expect, test } from 'bun:test';
import { OpenCode } from '@opencode/client';
import type { Session } from '@/lib/opencode/model';
import type { SessionSidebarRowModel } from './sessionSidebarRowModel';

const withDom = async (run: (container: HTMLElement, render: (node: React.ReactNode) => Promise<void>) => Promise<void>) => {
  const win = new Window({ url: 'http://localhost' });
  const values = { window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage, requestAnimationFrame: win.requestAnimationFrame.bind(win), cancelAnimationFrame: win.cancelAnimationFrame.bind(win), ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, Event: win.Event, MouseEvent: win.MouseEvent, PointerEvent: win.PointerEvent, KeyboardEvent: win.KeyboardEvent, getComputedStyle: win.getComputedStyle.bind(win), IS_REACT_ACT_ENVIRONMENT: true };
  const previous = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const { createRoot } = await import('react-dom/client');
  const container = document.createElement('div');
  Object.defineProperties(container, { clientWidth: { value: 300 }, clientHeight: { value: 600 } });
  document.body.append(container);
  const root = createRoot(container);
  try {
    await run(container, (node) => act(async () => root.render(node)));
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await win.happyDOM.close();
  }
};

const mouse = (target: Element | null, type: string, init: MouseEventInit = {}) => act(async () => {
  target?.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
});

const model: SessionSidebarRowModel = {
  rows: ['a', 'b'].map((key) => ({ kind: 'empty', key, estimateSize: 32, emptyKind: 'sidebar' })),
  selectionEntries: [],
  selectionDescendantIds: [],
  stickyHeaders: [],
  folderDropTargets: [],
  folderAuthorityByOwner: new Map(),
  sessionById: new Map(),
  searchMatchCount: 0,
  rowIndexByKey: new Map([['a', 0], ['b', 1]]),
};

const renderPressRows = async (render: (node: React.ReactNode) => Promise<void>, container: HTMLElement) => {
  const { SessionSidebarRows } = await import('./SessionSidebarRows');
  const clicked: string[] = [];
  await render(<SessionSidebarRows
    model={model}
    scrollElement={container}
    pinnedRowIndexes={new Set()}
    renderRow={(row) => <button type="button" id={row.key} onClick={() => clicked.push(row.key)}>{row.key}</button>}
    onFirstVisibleIndexChange={() => undefined}
  />);
  return clicked;
};

test('a press released over another row without moving the pointer clicks the pressed row', () => withDom(async (container, render) => {
  const clicked = await renderPressRows(render, container);
  await mouse(container.querySelector('#a'), 'mousedown', { clientX: 10, clientY: 10 });
  await mouse(container.querySelector('#b'), 'mouseup', { clientX: 11, clientY: 10 });
  expect(clicked).toEqual(['a']);
}));

test('a press released on its own row or after a drag adds no click', () => withDom(async (container, render) => {
  const clicked = await renderPressRows(render, container);
  await mouse(container.querySelector('#a'), 'mousedown', { clientX: 10, clientY: 10 });
  await mouse(container.querySelector('#a'), 'mouseup', { clientX: 10, clientY: 10 });
  await mouse(container.querySelector('#a'), 'mousedown', { clientX: 10, clientY: 10 });
  await mouse(container.querySelector('#b'), 'mouseup', { clientX: 10, clientY: 40 });
  await mouse(container.querySelector('#a'), 'mousedown', { clientX: 10, clientY: 10, button: 2 });
  await mouse(container.querySelector('#b'), 'mouseup', { clientX: 10, clientY: 10, button: 2 });
  expect(clicked).toEqual([]);
}));

test('a session row opens on the first click after a right-click and on its padding', () => withDom(async (container, render) => {
  const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
  const { I18nProvider } = await import('@/lib/i18n');
  const { SyncProvider } = await import('@/sync/sync-context');
  const { SessionNodeItem } = await import('./sessions/SessionNodeItem');
  const session: Session = {
    id: 'session-1', projectID: 'project', cost: 0, title: 'Session one', directory: '/workspace', time: { created: 1, updated: 1 },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  };
  const opened: string[] = [];
  const sdk = OpenCode.make({ baseUrl: 'http://localhost', fetch: () => new Promise<Response>(() => undefined) });
  const noop = () => undefined;
  await render(<ThemeSystemProvider><I18nProvider><SyncProvider sdk={sdk} directory="/workspace"><SessionNodeItem
    node={{ session, children: [], worktree: null }}
    ownsWork
    groupDirectory="/workspace"
    pinnedSessionIds={new Set()}
    expandedParents={new Set()}
    hasSessionSearchQuery={false}
    normalizedSessionSearchQuery=""
    editingId={null}
    editingRowKey={null}
    setEditingId={noop}
    setEditingRowKey={noop}
    editTitle=""
    setEditTitle={noop}
    handleSaveEdit={noop}
    handleCancelEdit={noop}
    toggleParent={noop}
    handleSessionSelect={(id) => opened.push(id)}
    handleSessionDoubleClick={noop}
    handleCopySessionId={noop}
    openSidebarMenuKey={null}
    setOpenSidebarMenuKey={noop}
    createFolderAndStartRename={() => null}
    handleDeleteSession={noop}
    handleRestoreSession={noop}
    mobileVariant={false}
    alwaysShowActions={false}
    subtreeContainsEditing={new Set()}
    menuOpenSessionId={null}
    nodeStructureKey="session-1"
  /></SyncProvider></I18nProvider></ThemeSystemProvider>);
  const box = container.querySelector('[data-session-row-box]');
  const title = box?.querySelector('[data-session-row-main]') ?? null;
  expect(title).not.toBeNull();
  await mouse(title, 'mousedown', { button: 2 });
  await mouse(title, 'click');
  expect(opened).toHaveLength(1);
  expect(box?.parentElement?.closest('[role="button"]')).not.toBeNull();
  await mouse(box, 'click');
  expect(opened).toHaveLength(2);
  await mouse(title, 'click', { ctrlKey: true });
  expect(opened).toHaveLength(2);
}));

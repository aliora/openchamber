import React, { act } from 'react';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import { BulkActionBar } from '@/components/session/sidebar/folders/BulkActionBar';
import { I18nProvider } from '@/lib/i18n';
import { useSessionMultiSelectStore } from '@/stores/useSessionMultiSelectStore';
import { MobileHostModelHeader } from './MobileHostSections';
import { MobileSwipeActionsRow, ROW_ACTIONS_WIDTH } from './MobileSessionSwipe';

const LONGER_THAN_LONG_PRESS_MS = 600;

let dom: Window;
let root: Root;
let container: HTMLElement;
const originals = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  dom = new Window({ url: 'http://localhost' });
  for (const [name, value] of Object.entries({
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    Node: dom.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  useSessionMultiSelectStore.getState().disable();
  await dom.happyDOM.close();
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

const touch = (type: string, clientX: number) => act(async () => {
  const event = new dom.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ clientX, clientY: 10 }] });
  dom.document.querySelector('[data-row]')!.dispatchEvent(event);
});

const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

const renderRow = (onLongPress: () => void) => act(async () => root.render(
  <I18nProvider>
    <MobileSwipeActionsRow actionsWidth={ROW_ACTIONS_WIDTH} revealed={false} onRevealedChange={() => {}} onLongPress={onLongPress} actions={null}>
      <div data-row>Session row</div>
    </MobileSwipeActionsRow>
  </I18nProvider>,
));

test('holding a row reports a long press; a swipe or a short tap does not', async () => {
  let presses = 0;
  await renderRow(() => { presses += 1; });

  await touch('touchstart', 100);
  await touch('touchend', 100);
  await wait(LONGER_THAN_LONG_PRESS_MS);
  expect(presses).toBe(0);

  await touch('touchstart', 100);
  await touch('touchmove', 60);
  await wait(LONGER_THAN_LONG_PRESS_MS);
  await touch('touchend', 60);
  expect(presses).toBe(0);

  await touch('touchstart', 100);
  await wait(LONGER_THAN_LONG_PRESS_MS);
  expect(presses).toBe(1);
});

test('the phone bar names its actions and disables them until something is selected', async () => {
  const calls: string[] = [];
  const render = (selectedCount: number, archivedBucket: boolean) => act(async () => root.render(
    <I18nProvider>
      <BulkActionBar
        touch
        selectedCount={selectedCount}
        scopeKey={null}
        scopeFolders={[]}
        archivedBucket={archivedBucket}
        onMoveToFolder={() => {}}
        onCreateFolderAndMove={() => {}}
        onRemoveFromFolder={() => {}}
        canRemoveFromFolder={false}
        onRestore={() => calls.push('restore')}
        onArchive={() => calls.push('archive')}
        onDelete={() => calls.push('delete')}
        onSelectAll={() => calls.push('all')}
        onDone={() => calls.push('done')}
      />
    </I18nProvider>,
  ));
  const button = (label: string) => Array.from(container.querySelectorAll('button')).find((entry) => entry.textContent === label);

  await render(0, false);
  expect(button('Archive')?.disabled).toBe(true);
  expect(button('Delete')?.disabled).toBe(true);
  expect(button('Select all')?.disabled).toBe(false);

  await render(2, false);
  for (const label of ['Select all', 'Archive', 'Delete', 'Cancel']) await act(async () => button(label)?.click());
  expect(calls).toEqual(['all', 'archive', 'delete', 'done']);

  await render(2, true);
  expect(button('Archive')).toBeUndefined();
  await act(async () => button('Restore')?.click());
  expect(calls.at(-1)).toBe('restore');
});

test('a server header keeps only its fold while selecting', async () => {
  let toggles = 0;
  await act(async () => root.render(
    <I18nProvider>
      <MobileHostModelHeader
        header={{ kind: 'active', descriptor: { id: 'desk', label: 'Desk', kind: 'direct', displayUrl: 'http://desk.local', runtimeKey: 'host:desk', monitored: true } }}
        collapsed={false}
        onToggle={() => { toggles += 1; }}
        onNewSession={() => {}}
        onOpened={() => {}}
      />
    </I18nProvider>,
  ));
  expect(container.querySelectorAll('button')).toHaveLength(2);

  await act(async () => useSessionMultiSelectStore.getState().enable());
  const buttons = container.querySelectorAll('button');
  expect(buttons).toHaveLength(1);
  await act(async () => buttons[0]?.click());
  expect(toggles).toBe(1);
});

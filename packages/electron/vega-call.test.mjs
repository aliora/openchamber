import { EventEmitter } from 'node:events';
import { describe, expect, test } from 'bun:test';

import { createVegaCalls, vegaAttentionAction, vegaCallDockMenuItems } from './vega-call.mjs';

const fakeCalls = () => {
  const held = new Set();
  let nextId = 1;
  const shown = [];
  const calls = createVegaCalls({
    powerSaveBlocker: {
      start: () => {
        const id = nextId++;
        held.add(id);
        return id;
      },
      stop: (id) => held.delete(id),
    },
    show: (active) => shown.push(active),
  });
  return { calls, held, shown };
};

describe('vega calls', () => {
  test('holds off App Nap only while a call is on somewhere', () => {
    const { calls, held, shown } = fakeCalls();
    expect(calls.active).toBe(false);
    calls.set(1, true);
    calls.set(1, true);
    calls.set(2, true);
    expect(held.size).toBe(1);
    expect(calls.has(1)).toBe(true);
    calls.set(1, false);
    expect(calls.active).toBe(true);
    calls.reset(2);
    expect(calls.active).toBe(false);
    expect(held.size).toBe(0);
    expect(shown).toEqual([true, false]);
  });

  test('a window closed without ending its call no longer counts', () => {
    const { calls, held } = fakeCalls();
    calls.set(7, true);
    expect(calls.ids()).toEqual([7]);
    calls.reset(7);
    calls.reset(7);
    expect(calls.ids()).toEqual([]);
    expect(held.size).toBe(0);
  });

  test('turning a call off in a window without one changes nothing', () => {
    const { calls, shown } = fakeCalls();
    calls.set(3, false);
    expect(calls.active).toBe(false);
    expect(shown).toEqual([]);
  });

  for (const event of ['did-navigate', 'render-process-gone']) {
    test(`${event} on the page that reported the call ends it`, () => {
      const { calls, held, shown } = fakeCalls();
      const page = new EventEmitter();
      const otherPage = new EventEmitter();
      calls.watchPage(1, page);
      calls.watchPage(2, otherPage);
      calls.set(1, true);
      otherPage.emit(event);
      expect(calls.active).toBe(true);
      page.emit(event);
      expect(calls.active).toBe(false);
      expect(held.size).toBe(0);
      expect(shown).toEqual([true, false]);
    });
  }

  test('quitting ends every call and lets the app sleep again', () => {
    const { calls, held, shown } = fakeCalls();
    calls.set(1, true);
    calls.set(2, true);
    calls.resetAll();
    expect(calls.ids()).toEqual([]);
    expect(held.size).toBe(0);
    expect(shown).toEqual([true, false]);
  });
});

describe('vega dock menu', () => {
  test('offers ending the call only while one is on', () => {
    expect(vegaCallDockMenuItems(true, 'End Vega Call')).toEqual([{ id: 'end-vega-call', label: 'End Vega Call' }]);
    expect(vegaCallDockMenuItems(false, 'End Vega Call')).toEqual([]);
  });
});

describe('vega attention', () => {
  test('a hidden or minimized window is brought forward', () => {
    expect(vegaAttentionAction({ visible: false, minimized: false, focused: false })).toBe('reveal');
    expect(vegaAttentionAction({ visible: true, minimized: true, focused: false })).toBe('reveal');
  });

  test('a visible window behind another app bounces the Dock, a focused one is left alone', () => {
    expect(vegaAttentionAction({ visible: true, minimized: false, focused: false })).toBe('bounce');
    expect(vegaAttentionAction({ visible: true, minimized: false, focused: true })).toBe('none');
  });
});

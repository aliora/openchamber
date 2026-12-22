import { beforeEach, describe, expect, mock, test } from 'bun:test';

let electron = true;
let localOrigin = true;
const calls: Array<[string, Record<string, unknown> | undefined]> = [];

mock.module('@/lib/desktop', () => ({
  canUseElectronDesktopIPC: () => electron,
  isDesktopLocalOriginActive: () => localOrigin,
  invokeDesktop: async (command: string, args?: Record<string, unknown>) => {
    calls.push([command, args]);
    return null;
  },
}));

const { drawVegaAttention, reportVegaCall } = await import('./vega-desktop');

describe('vega desktop bridge', () => {
  beforeEach(() => {
    electron = true;
    localOrigin = true;
    calls.length = 0;
  });

  test('tells the desktop app when a call starts and ends', () => {
    reportVegaCall(true);
    reportVegaCall(false);
    expect(calls).toEqual([['desktop_vega_call', { active: true }], ['desktop_vega_call', { active: false }]]);
  });

  test('asks the desktop app to bring a waiting permission forward', () => {
    drawVegaAttention();
    expect(calls).toEqual([['desktop_vega_attention', undefined]]);
  });

  test('says nothing from a browser or a remote host page', () => {
    electron = false;
    reportVegaCall(true);
    electron = true;
    localOrigin = false;
    drawVegaAttention();
    expect(calls).toEqual([]);
  });
});

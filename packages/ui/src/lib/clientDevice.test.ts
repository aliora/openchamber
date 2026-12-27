import { afterEach, describe, expect, test } from 'bun:test';

import { readClientDevice, withDeviceOrigin } from './clientDevice';

const saved = { window: Object.getOwnPropertyDescriptor(globalThis, 'window'), navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };

type DesktopWindow = { __OPENCHAMBER_ELECTRON__: { runtime: string }; __OPENCHAMBER_DEVICE_NAME__: string };

const runOn = (userAgent: string, windowProps: Partial<DesktopWindow> = {}) => {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent, platform: '', maxTouchPoints: 0 } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: windowProps });
};

afterEach(() => {
  for (const [key, descriptor] of Object.entries(saved)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

describe('readClientDevice', () => {
  test('names the machine the desktop app runs on', () => {
    runOn('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', { __OPENCHAMBER_ELECTRON__: { runtime: 'electron' }, __OPENCHAMBER_DEVICE_NAME__: 'office-pc' });
    expect(readClientDevice()).toEqual({ name: 'office-pc', app: 'desktop', os: 'windows' });
  });

  test('a browser gives its system and no name', () => {
    runOn('Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X)');
    expect(readClientDevice()).toEqual({ app: 'browser', os: 'ios' });
    runOn('Mozilla/5.0 (X11; Linux x86_64)');
    expect(readClientDevice()).toEqual({ app: 'browser', os: 'linux' });
  });
});

test('withDeviceOrigin keeps the other metadata of the prompt', () => {
  runOn('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
  expect(withDeviceOrigin({ a: 1, openchamber: { b: 2 } })).toEqual({
    a: 1,
    openchamber: { b: 2, origin: { device: { app: 'browser', os: 'macos' } } },
  });
});

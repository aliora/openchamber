import { describe, expect, mock, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

let native = false;
let sessionCalls = 0;

mock.module('@/lib/nativeVegaScreen', () => ({
  hasNativeVegaScreen: () => native,
  openNativeVegaScreen: async () => undefined,
}));

const themeSystem = await import('@/contexts/useThemeSystem');
mock.module('@/contexts/useThemeSystem', () => ({
  ...themeSystem,
  useThemeSystem: () => ({ availableThemes: [], lightThemeId: '', darkThemeId: '' }),
}));

mock.module('./useVegaSession', () => {
  const useVegaSession = () => {
    sessionCalls += 1;
    throw new Error('web session');
  };
  const useVegaSessionStore = Object.assign(() => {
    throw new Error('web store');
  }, { getState: () => ({ jobs: [] }) });
  return { useVegaSession, useVegaSessionStore };
});

const { I18nProvider } = await import('@/lib/i18n');
const { VegaView } = await import('./VegaView');

const render = () => renderToStaticMarkup(
  <I18nProvider>
    <VegaView />
  </I18nProvider>,
);

describe('VegaView', () => {
  test('on iOS with the native screen it neither connects nor shows an approval sheet', () => {
    native = true;
    sessionCalls = 0;
    const html = render();
    expect(sessionCalls).toBe(0);
    expect(html).not.toContain('<form');
  });

  test('elsewhere it opens the web conversation', () => {
    native = false;
    sessionCalls = 0;
    expect(render).toThrow('web session');
    expect(sessionCalls).toBe(1);
  });
});

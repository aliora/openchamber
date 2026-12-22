import { describe, expect, test } from 'bun:test';

import { useUIStore } from '@/stores/useUIStore';

describe('Vega surface flag', () => {
  test('opening Vega closes the other full-page surfaces, and they close it', () => {
    const store = useUIStore.getState();
    store.setOverviewFeatureAvailable(true);
    store.setOverviewOpen(true);
    store.setVegaOpen(true);
    expect(useUIStore.getState().isVegaOpen).toBe(true);
    expect(useUIStore.getState().isOverviewOpen).toBe(false);

    useUIStore.getState().setArchivePageOpen(true);
    expect(useUIStore.getState().isVegaOpen).toBe(false);

    useUIStore.getState().setVegaOpen(true);
    useUIStore.getState().closeMainSurfaces();
    expect(useUIStore.getState().isVegaOpen).toBe(false);
  });

  test('turning Vega off in Settings closes its view', () => {
    useUIStore.getState().setVegaEnabled(true);
    useUIStore.getState().setVegaOpen(true);
    useUIStore.getState().setVegaEnabled(false);
    expect(useUIStore.getState().isVegaOpen).toBe(false);
  });
});

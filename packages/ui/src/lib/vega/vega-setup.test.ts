import { describe, expect, test } from 'bun:test';

import { settleSetupOpen, shouldOfferVegaSetup, vegaSetupSteps } from './vega-setup';

describe('Vega setup steps', () => {
  test('Gemini engines ask for a key and a voice before the default machine', () => {
    expect(vegaSetupSteps('auto')).toEqual(['engine', 'key', 'voice', 'host', 'done']);
    expect(vegaSetupSteps('gemini')).toEqual(['engine', 'key', 'voice', 'host', 'done']);
  });

  test('the fallback engine skips the Google key and voice', () => {
    expect(vegaSetupSteps('fallback')).toEqual(['engine', 'host', 'done']);
  });
});

describe('offering Vega setup', () => {
  test('opens while a Gemini engine has no key', () => {
    expect(shouldOfferVegaSetup({ engine: 'auto', keySet: false, dismissed: false })).toBe(true);
    expect(shouldOfferVegaSetup({ engine: 'gemini', keySet: false, dismissed: false })).toBe(true);
  });

  test('stays closed once a key is saved, on the fallback engine, or after it was dismissed', () => {
    expect(shouldOfferVegaSetup({ engine: 'auto', keySet: true, dismissed: false })).toBe(false);
    expect(shouldOfferVegaSetup({ engine: 'fallback', keySet: false, dismissed: false })).toBe(false);
    expect(shouldOfferVegaSetup({ engine: 'auto', keySet: false, dismissed: true })).toBe(false);
  });
});

describe('keeping setup open or closed', () => {
  test('waits until the page has loaded before deciding', () => {
    expect(settleSetupOpen(null, { ready: false, offered: false })).toBeNull();
    expect(settleSetupOpen(null, { ready: true, offered: true })).toBe(true);
    expect(settleSetupOpen(null, { ready: true, offered: false })).toBe(false);
  });

  test('stays open after a key is saved or the fallback engine is picked in the wizard', () => {
    expect(settleSetupOpen(true, { ready: true, offered: false })).toBe(true);
  });

  test('does not pop up later when the key is cleared on the page', () => {
    expect(settleSetupOpen(false, { ready: true, offered: true })).toBe(false);
  });
});

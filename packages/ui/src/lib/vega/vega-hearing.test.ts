import { describe, expect, test } from 'bun:test';

const { localHearingEngines } = await import('./vega-settings');

describe('localHearingEngines', () => {
  test('lists the engines that need a model on this host, once each', () => {
    expect(localHearingEngines('gemini-3.5-flash', 'whisper-base')).toEqual(['whisper-base']);
    expect(localHearingEngines('whisper-turbo', 'whisper-base')).toEqual(['whisper-turbo', 'whisper-base']);
    expect(localHearingEngines('whisper-base', 'whisper-base')).toEqual(['whisper-base']);
    expect(localHearingEngines('gemini-3.8-flash', 'text')).toEqual([]);
  });
});

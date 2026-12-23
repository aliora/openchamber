import type { VegaVoiceEngineSetting } from './vega-settings';

export type VegaSetupStep = 'engine' | 'key' | 'voice' | 'host' | 'done';

/** The fallback engine needs no Google key and speaks with the machine's own voice, so it skips those steps. */
export const vegaSetupSteps = (engine: VegaVoiceEngineSetting): VegaSetupStep[] =>
  engine === 'fallback' ? ['engine', 'host', 'done'] : ['engine', 'key', 'voice', 'host', 'done'];

/**
 * Whether setup is open: decided once, when the page has what it needs, and then kept until the user changes it,
 * so saving a key or picking the fallback engine inside the wizard does not close it.
 */
export const settleSetupOpen = (current: boolean | null, { ready, offered }: { ready: boolean; offered: boolean }) =>
  current ?? (ready ? offered : null);

/** Setup opens by itself while Vega has neither an ElevenLabs nor a Google key and would need one, until it is dismissed. */
export const shouldOfferVegaSetup = ({ engine, keySet, dismissed }: { engine: VegaVoiceEngineSetting; keySet: boolean; dismissed: boolean }) =>
  !dismissed && engine !== 'fallback' && !keySet;

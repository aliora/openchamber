import { useCallback, useEffect, useState } from 'react';

import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import type { DesktopSettings } from '@/lib/settings/registry';

const VEGA_KEYS = [
  'vegaVoiceEngine',
  'vegaBrainModel',
  'vegaSttPrimary',
  'vegaSttFallback',
  'vegaSttHints',
  'vegaGeminiEndpoint',
  'vegaModel',
  'vegaVertexProject',
  'vegaVertexRegion',
  'vegaVoice',
  'vegaElevenVoice',
  'vegaFallbackVoice',
  'vegaDefaultHostId',
  'vegaVaultDir',
  'vegaEndOfSpeechMs',
  'vegaSilenceTimeoutSec',
  'vegaCriticalPatterns',
  'vegaVoiceApprovable',
] as const satisfies readonly (keyof DesktopSettings)[];

export type VegaSettingsValues = Pick<DesktopSettings, (typeof VEGA_KEYS)[number]>;

/** This machine's Vega entries in settings.json, read once and written through as they change. */
export const useVegaSettings = () => {
  const [values, setValues] = useState<VegaSettingsValues>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void loadDesktopSettings()
      .then((data) => {
        if (cancelled) return;
        setValues(Object.fromEntries(VEGA_KEYS.map((key) => [key, data?.[key]])) as VegaSettingsValues);
        setLoaded(true);
      })
      .catch((error) => console.warn('Failed to load Vega settings:', error));
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback((patch: VegaSettingsValues) => {
    setValues((current) => ({ ...current, ...patch }));
    return updateDesktopSettings(patch);
  }, []);

  return { values, loaded, save };
};

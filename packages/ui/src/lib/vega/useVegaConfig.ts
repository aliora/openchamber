import { useCallback, useEffect, useState } from 'react';

import { fetchVegaConfig, type VegaConfig } from './vega-config-api';

/** The masked Vega connection settings, loaded once for the Settings section. */
export const useVegaConfig = () => {
  const [config, setConfig] = useState<VegaConfig | null>(null);
  const reload = useCallback(() => {
    void fetchVegaConfig()
      .then(setConfig)
      .catch((error) => console.warn('Failed to load Vega connection settings:', error instanceof Error ? error.message : error));
  }, []);
  useEffect(reload, [reload]);
  return { config, setConfig, reload };
};

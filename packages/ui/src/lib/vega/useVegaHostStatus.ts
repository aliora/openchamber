import { useEffect, useState } from 'react';

import { testVegaConnection, type VegaConfig } from './vega-config-api';

export type VegaHostStatus = 'checking' | 'online' | 'offline';

/** Whether each saved remote host answers with its token, checked once per host list. */
export const useVegaHostStatus = (hosts: VegaConfig['hosts'] | undefined): ReadonlyMap<string, VegaHostStatus> => {
  const [status, setStatus] = useState<ReadonlyMap<string, VegaHostStatus>>(new Map());

  useEffect(() => {
    if (!hosts) return;
    let cancelled = false;
    setStatus(new Map(hosts.map((host) => [host.id, 'checking'])));
    for (const host of hosts) {
      void testVegaConnection({ target: 'host', hostId: host.id })
        .then((result) => (result.ok ? 'online' : 'offline'))
        .catch(() => 'offline' as const)
        .then((next) => {
          if (!cancelled) setStatus((current) => new Map(current).set(host.id, next));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [hosts]);

  return status;
};

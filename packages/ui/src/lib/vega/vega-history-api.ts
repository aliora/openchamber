import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';

const failureSchema = z.object({ error: z.string() });

/** Deletes Vega's saved conversation on the server; every connected client is told to empty its lines. */
export const clearVegaHistory = async (): Promise<void> => {
  const response = await runtimeFetch('/api/vega/history', { method: 'DELETE', headers: { Accept: 'application/json' } });
  if (response.ok) return;
  const failure = failureSchema.safeParse(await response.json().catch(() => null));
  throw new Error(failure.success ? failure.data.error : `HTTP ${response.status}`);
};

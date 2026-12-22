import { z } from 'zod';

import { runtimeFetch } from '@/lib/runtime-fetch';

import { approvalTypeSchema } from './vega-client';

const ruleSchema = approvalTypeSchema.extend({ id: z.string(), example: z.string(), createdAt: z.number() });
const rulesSchema = z.object({ rules: z.array(ruleSchema) });
const failureSchema = z.object({ error: z.string() });

export type VegaAlwaysApproval = z.infer<typeof ruleSchema>;

const request = async (path: string, method: 'GET' | 'DELETE'): Promise<VegaAlwaysApproval[]> => {
  const response = await runtimeFetch(`/api/vega/always-approvals${path}`, { method, headers: { Accept: 'application/json' } });
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return rulesSchema.parse(body).rules;
  const failure = failureSchema.safeParse(body);
  throw new Error(failure.success ? failure.data.error : `HTTP ${response.status}`);
};

/** What Vega does without asking, shared by every device of this server. */
export const fetchVegaAlwaysApprovals = () => request('', 'GET');

/** Takes one rule back and returns the rest. */
export const removeVegaAlwaysApproval = (id: string) => request(`/${encodeURIComponent(id)}`, 'DELETE');

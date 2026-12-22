import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';

const outcomeSchema = z.object({
  outcome: z.enum(['reset', 'refused', 'unconfirmed']),
  reason: z.string().optional(),
});

export type LimitResetOutcome = z.infer<typeof outcomeSchema>;

// Longer than the server's own deadlines, so its answer arrives first.
const TIMEOUT_MS = 60_000;

/** Never rejects: a lost answer may hide a spent reset, so it reads as unconfirmed. */
export const claimLimitReset = async (request: { accountId: string; grantId: string }): Promise<LimitResetOutcome> => {
  try {
    const response = await runtimeFetch('/api/quota/claude/limit-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return outcomeSchema.parse(await response.json());
  } catch {
    return { outcome: 'unconfirmed' };
  }
};

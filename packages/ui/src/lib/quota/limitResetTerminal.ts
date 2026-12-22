import { z } from 'zod';
import { runtimeFetch } from '@/lib/runtime-fetch';

const answerSchema = z.object({ command: z.string().min(1).nullable() });

const TIMEOUT_MS = 15_000;

/** Null when the machine has no Claude Code or its server cannot name the command. */
export const readLimitResetCommand = async (accountId: string): Promise<string | null> => {
  try {
    const response = await runtimeFetch(`/api/quota/claude/limit-reset/terminal-command?${new URLSearchParams({ accountId })}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return answerSchema.parse(await response.json()).command;
  } catch {
    return null;
  }
};

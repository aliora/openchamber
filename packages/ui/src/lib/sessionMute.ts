import { z } from 'zod';
import type { Metadata, Session } from '@/lib/opencode/model';

/**
 * A silenced session has `session.metadata.openchamber.notify: false`: the server sends no notification for it or
 * for a session under it. A scheduled task with its notifications off starts its sessions this way.
 */
const mutedSchema = z.object({ openchamber: z.object({ notify: z.literal(false) }) });

export const isSessionMuted = (session: Session | null | undefined): boolean => mutedSchema.safeParse(session?.metadata).success;

const openchamberSchema = z.object({ openchamber: z.record(z.string(), z.json()) });

/** Always an explicit `true` or `false`, because Vega takes an absent value as nothing said and keeps its own mute. */
export const withSessionMuted = (metadata: Metadata, muted: boolean): Metadata => ({
  ...metadata,
  openchamber: { ...openchamberSchema.safeParse(metadata).data?.openchamber, notify: !muted },
});

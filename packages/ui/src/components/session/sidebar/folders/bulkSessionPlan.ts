import type { readGlobalSessionLineage } from '@/stores/sessionLineage';

export type BulkSessionPlan = {
  /** Every session the action reaches, each parent before its subsessions. */
  sessionIds: string[];
  /** How many of them come along as subsessions of a selected one. */
  subtaskCount: number;
  /** Selected sessions left alone because they, or a subsession, still run. */
  runningIds: string[];
};

/**
 * What a bulk archive or delete reaches, with the same subtree as the single
 * action (`collectSessionSubtreeIds`). A family with work in progress is left
 * out whole: the server deletes subsessions with their parent, so deleting an
 * idle parent would end the run below it.
 */
export const planBulkSessionAction = (
  selectedIds: readonly string[],
  hardDelete: boolean,
  lineage: ReturnType<typeof readGlobalSessionLineage>,
  isRunning: (sessionId: string) => boolean,
): BulkSessionPlan => {
  const families = selectedIds.map((id) => ({ id, descendants: lineage.descendantsOf(id, 'all') }));
  const nestedIds = new Set(families.flatMap(({ descendants }) => descendants.map((session) => session.id)));
  const plan: BulkSessionPlan = { sessionIds: [], subtaskCount: 0, runningIds: [] };
  for (const { id, descendants } of families) {
    if (nestedIds.has(id)) continue;
    if (isRunning(id) || descendants.some((session) => isRunning(session.id))) {
      plan.runningIds.push(id);
      continue;
    }
    const reached = hardDelete ? descendants : lineage.descendantsOf(id, 'activeThroughArchived');
    plan.sessionIds.push(id, ...reached.map((session) => session.id));
    plan.subtaskCount += reached.length;
  }
  return plan;
};

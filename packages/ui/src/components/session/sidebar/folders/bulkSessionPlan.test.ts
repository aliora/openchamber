import { describe, expect, test } from 'bun:test';
import type { Session } from '@/lib/opencode/model';
import { createSessionLineage } from '@/stores/sessionLineage';
import { planBulkSessionAction } from './bulkSessionPlan';

const session = (id: string, parentID?: string, archived?: number): Session => (
  // SAFETY: the lineage reads only id, parentID, and time.archived.
  { id, parentID, time: { created: 1, updated: 1, archived } } as Session
);
const lineage = createSessionLineage([
  session('parent'),
  session('child', 'parent'),
  session('archived-child', 'parent', 5),
  session('single'),
]);
const running = (...ids: string[]) => (id: string) => ids.includes(id);

describe('planBulkSessionAction', () => {
  test('a delete reaches every subsession, once, after its parent', () => {
    expect(planBulkSessionAction(['child', 'parent', 'single'], true, lineage, running())).toEqual({
      sessionIds: ['parent', 'child', 'archived-child', 'single'],
      subtaskCount: 2,
      runningIds: [],
    });
  });

  test('an archive leaves already archived subsessions alone', () => {
    expect(planBulkSessionAction(['parent'], false, lineage, running()).sessionIds).toEqual(['parent', 'child']);
  });

  test('a running subsession keeps its whole family out', () => {
    expect(planBulkSessionAction(['parent', 'child', 'single'], true, lineage, running('child'))).toEqual({
      sessionIds: ['single'],
      subtaskCount: 0,
      runningIds: ['parent'],
    });
  });
});

import { describe, expect, test } from 'bun:test';
import { planBulkSessionAction } from './bulkSessionPlan';

const CHILDREN: Record<string, { id: string; archived?: boolean }[]> = {
  parent: [{ id: 'child' }, { id: 'archived-child', archived: true }],
};
const lineage = {
  descendantsOf: (id: string, policy: string) => (CHILDREN[id] ?? [])
    .filter((child) => policy === 'all' || !child.archived)
    .map((child) => ({ id: child.id })),
} as unknown as Parameters<typeof planBulkSessionAction>[2];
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

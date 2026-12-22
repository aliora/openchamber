import { describe, expect, test } from 'bun:test';
import { resolveBulkDeleteConfirmation, resolveSelectionFolderScopes } from './useSidebarBulkActions';

describe('sidebar bulk project scopes', () => {
  test('uses every root and worktree scope owned by the selected project', () => {
    const scopes = resolveSelectionFolderScopes('project-a', (projectId) => projectId === 'project-a'
      ? [
        { scopeKey: '/workspace/project-a', directory: '/workspace/project-a' },
        { scopeKey: '/workspace/project-a-worktree', directory: '/workspace/project-a-worktree' },
      ]
      : []);

    expect(scopes).toEqual(['/workspace/project-a', '/workspace/project-a-worktree']);
  });

  test('keeps a directory scope when no project scope owns it', () => {
    expect(resolveSelectionFolderScopes('/workspace/vscode', () => [])).toEqual(['/workspace/vscode']);
  });
});

const planAll = (ids: readonly string[]) => ({ sessionIds: [...ids], subtaskCount: 0, runningIds: [] });

describe('bulk delete confirmation authority', () => {
  test('executes only the unchanged immutable target snapshot', () => {
    const value = { selectedIds: ['a', 'b'], sessionIds: ['a', 'b'], subtaskCount: 0, runningIds: [], archivedBucket: true };
    const sessions = new Map([
      ['a', { time: { archived: 1 } }],
      ['b', { time: { archived: 2 } }],
    ]);

    expect(resolveBulkDeleteConfirmation(value, sessions, planAll)).toEqual({ ready: true, value });
  });

  test('requires confirmation again when targets change, keeping a requested delete a delete', () => {
    const value = { selectedIds: ['a', 'b'], sessionIds: ['a', 'b'], subtaskCount: 0, runningIds: [], archivedBucket: true };
    const sessions = new Map([['a', { time: { archived: 0 } }]]);

    expect(resolveBulkDeleteConfirmation(value, sessions, planAll)).toEqual({
      ready: false,
      value: { selectedIds: ['a'], sessionIds: ['a'], subtaskCount: 0, runningIds: [], archivedBucket: true },
    });
  });

  test('turns a requested archive into a delete once every target is already archived', () => {
    const value = { selectedIds: ['a', 'b'], sessionIds: ['a', 'b'], subtaskCount: 0, runningIds: [], archivedBucket: false };
    const sessions = new Map([['a', { time: { archived: 1 } }], ['b', { time: { archived: 2 } }]]);

    expect(resolveBulkDeleteConfirmation(value, sessions, planAll)).toEqual({
      ready: false,
      value: { selectedIds: ['a', 'b'], sessionIds: ['a', 'b'], subtaskCount: 0, runningIds: [], archivedBucket: true },
    });
  });

  test('asks again when a confirmed session started running meanwhile', () => {
    const value = { selectedIds: ['a', 'b'], sessionIds: ['a', 'b'], subtaskCount: 0, runningIds: [], archivedBucket: true };
    const sessions = new Map([['a', {}], ['b', {}]]);

    expect(resolveBulkDeleteConfirmation(value, sessions, () => ({ sessionIds: ['a'], subtaskCount: 0, runningIds: ['b'] }))).toEqual({
      ready: false,
      value: { selectedIds: ['a', 'b'], sessionIds: ['a'], subtaskCount: 0, runningIds: ['b'], archivedBucket: true },
    });
  });
});

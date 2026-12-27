import { describe, expect, test } from 'bun:test';

import type { Metadata, Session } from '@/lib/opencode/model';
import { isSessionMuted, withSessionMuted } from './sessionMute';

const session = (metadata: Metadata): Session => ({
  id: 'a', projectID: 'project', directory: '/repo', title: 'a', cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 }, metadata,
});

describe('a silenced session', () => {
  test('is one whose metadata says no notifications', () => {
    expect(isSessionMuted(session({ openchamber: { notify: false } }))).toBe(true);
    expect(isSessionMuted(session({ openchamber: { notify: true } }))).toBe(false);
    expect(isSessionMuted(session({}))).toBe(false);
    expect(isSessionMuted(null)).toBe(false);
  });

  test('is unmuted with an explicit value, and the rest of the metadata stays', () => {
    const muted = withSessionMuted({ other: 1, openchamber: { pinned: { at: 5 } } }, true);
    expect(muted).toEqual({ other: 1, openchamber: { pinned: { at: 5 }, notify: false } });
    expect(withSessionMuted(muted, false)).toEqual({ other: 1, openchamber: { pinned: { at: 5 }, notify: true } });
    expect(withSessionMuted({}, false)).toEqual({ openchamber: { notify: true } });
  });
});

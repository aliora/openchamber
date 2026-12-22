import { describe, expect, test } from 'bun:test';

import type { VegaActivityRow } from './useVegaSession';
import { ACTIVITY_VISIBLE_MS, liveStep } from './vega-display';

const row = (id: string, receivedAt: number): VegaActivityRow => ({ type: 'activity', id, jobId: 'j', hostLabel: 'Mac', kind: 'command', label: id, at: 0, receivedAt });

describe('liveStep', () => {
  test('is only the newest step, and nothing once that one has run out', () => {
    const rows = [row('old', 0), row('fresh', 3000)];
    expect(liveStep(rows, 3500)?.id).toBe('fresh');
    expect(liveStep(rows, 3000 + ACTIVITY_VISIBLE_MS)).toBeNull();
    expect(liveStep([], 0)).toBeNull();
  });
});

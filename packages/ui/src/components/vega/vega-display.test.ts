import { describe, expect, test } from 'bun:test';

import type { VegaActivityRow } from './useVegaSession';
import { ACTIVITY_VISIBLE_MS, visibleActivity } from './vega-display';

const row = (id: string, receivedAt: number): VegaActivityRow => ({ type: 'activity', id, jobId: 'j', hostLabel: 'Mac', kind: 'command', label: id, at: 0, receivedAt });

describe('visibleActivity', () => {
  test('drops rows once they are older than the visible time', () => {
    const rows = [row('old', 0), row('fresh', 3000)];
    expect(visibleActivity(rows, ACTIVITY_VISIBLE_MS - 1).map((entry) => entry.id)).toEqual(['old', 'fresh']);
    expect(visibleActivity(rows, ACTIVITY_VISIBLE_MS).map((entry) => entry.id)).toEqual(['fresh']);
  });
});

import { describe, expect, test } from 'bun:test';

import type { VegaJob, VegaPendingItem } from '@/lib/vega/vega-client';

import type { VegaActivityRow, VegaTranscriptEntry } from './useVegaSession';
import { buildTimeline, deriveActivityStatus, followsAfterScroll, glideStep, nextRevealLength, waitingQuestions } from './vega-timeline';

const line = (id: string, at?: number): VegaTranscriptEntry => ({
  id, role: 'vega', text: id, final: true, spoken: false, flags: [], at, streamed: false,
});
const job = (id: string, startedAt: number): VegaJob => ({
  id, hostId: 'pi5', hostLabel: 'Pi5', sessionId: `s-${id}`, title: id, status: 'running', startedAt,
});
const activity = (kind: VegaActivityRow['kind'], receivedAt: number): VegaActivityRow => ({
  type: 'activity', id: `a-${receivedAt}`, jobId: 'j1', hostLabel: 'Pi5', kind, label: 'x', at: receivedAt, receivedAt,
});

const keys = (transcript: VegaTranscriptEntry[], jobs: VegaJob[]) => buildTimeline(transcript, jobs).map((item) => item.key);

describe('buildTimeline', () => {
  test('puts each job card after the last line sent before it started', () => {
    expect(keys([line('a', 10), line('b', 30), line('c', 50)], [job('late', 60), job('mid', 40), job('early', 20)])).toEqual([
      'line:a', 'job:early', 'line:b', 'job:mid', 'line:c', 'job:late',
    ]);
  });

  test('keeps a line without a time right after the line before it', () => {
    expect(keys([line('a', 10), line('b'), line('c', 50)], [job('j', 20)])).toEqual(['line:a', 'line:b', 'job:j', 'line:c']);
  });

  test('shows jobs alone when there is no conversation yet', () => {
    expect(keys([], [job('j2', 2), job('j1', 1)])).toEqual(['job:j1', 'job:j2']);
  });
});

describe('deriveActivityStatus', () => {
  test('says speaking whenever Vega speaks, even during a job edit', () => {
    expect(deriveActivityStatus('speaking', [activity('write', 1000)], 1000)).toBe('speaking');
  });

  test('says writing for a file edit and command for a shell call while the row is on screen', () => {
    expect(deriveActivityStatus('listening', [activity('write', 1000)], 2000)).toBe('writing');
    expect(deriveActivityStatus('thinking', [activity('command', 1000)], 2000)).toBe('command');
  });

  test('falls back to the voice state once the activity row has faded or is another kind', () => {
    expect(deriveActivityStatus('thinking', [activity('write', 1000)], 6000)).toBe('thinking');
    expect(deriveActivityStatus('listening', [activity('read', 1000)], 1500)).toBe('listening');
  });

  test('shows nothing while offline, or asleep and connecting with no job at work', () => {
    expect(deriveActivityStatus('asleep', [], 0)).toBeNull();
    expect(deriveActivityStatus('connecting', [], 0)).toBeNull();
    expect(deriveActivityStatus('offline', [activity('write', 0)], 0)).toBeNull();
  });
});

describe('nextRevealLength', () => {
  test('never passes the text it was given', () => {
    expect(nextRevealLength(0, 5, 10_000, false)).toBe(5);
    expect(nextRevealLength(8, 5, 16, true)).toBe(5);
  });

  test('writes a short answer at reading pace', () => {
    expect(Math.round(nextRevealLength(0, 100, 500, false))).toBe(20);
  });

  test('finishes a long written answer within six seconds', () => {
    let shown = 0;
    for (let frame = 0; frame < 6000 / 16 + 1; frame += 1) shown = nextRevealLength(shown, 2000, 16, false);
    expect(shown).toBe(2000);
  });

  test('closes most of the gap to spoken text within a second, without jumping', () => {
    let shown = 0;
    for (let frame = 0; frame < 60; frame += 1) shown = nextRevealLength(shown, 60, 16, true);
    expect(shown).toBeGreaterThan(55);
    expect(nextRevealLength(0, 60, 16, true)).toBeLessThan(10);
  });
});

describe('followsAfterScroll', () => {
  test('stops following when the user scrolls up, even within reach of the bottom', () => {
    expect(followsAfterScroll(true, 300, 500, 200)).toBe(false);
    expect(followsAfterScroll(true, 490, 500, 10)).toBe(false);
  });

  test('keeps following while the list scrolls itself down', () => {
    expect(followsAfterScroll(true, 520, 500, 300)).toBe(true);
  });

  test('keeps following when shrinking content pushes the list back to its end', () => {
    expect(followsAfterScroll(true, 300, 500, 0)).toBe(true);
  });

  test('stays off while the user reads above the bottom, even scrolling down', () => {
    expect(followsAfterScroll(false, 400, 300, 200)).toBe(false);
  });

  test('starts following again on the way down to the bottom', () => {
    expect(followsAfterScroll(false, 600, 300, 20)).toBe(true);
  });
});

describe('glideStep', () => {
  test('covers part of a small gap and always gets to the end', () => {
    expect(glideStep(100, 600, 16)).toBeGreaterThan(1);
    expect(glideStep(100, 600, 16)).toBeLessThan(100);
    expect(glideStep(0.5, 600, 16)).toBe(0.5);
  });

  test('jumps when more than a full view is missing', () => {
    expect(glideStep(5000, 600, 16)).toBe(5000);
  });
});

describe('waitingQuestions', () => {
  const question = (id: string, jobId: string): VegaPendingItem => ({
    id, jobId, kind: 'form', title: id, detail: '', critical: false, irreversible: false,
  });

  test('lists each job question once, then a question whose job is not listed', () => {
    const asking = { ...job('j1', 10), status: 'waiting' as const, pending: question('q1', 'j1') };
    expect(waitingQuestions([job('j0', 5), asking], question('q1', 'j1')).map((item) => item.id)).toEqual(['q1']);
    expect(waitingQuestions([asking], question('q2', 'gone')).map((item) => item.id)).toEqual(['q1', 'q2']);
    expect(waitingQuestions([job('j0', 5)], null)).toEqual([]);
  });
});

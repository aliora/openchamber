import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MIN_STEP_MS, STEP_LINGER_MS, createJobSteps } from './job-steps.js';

const write = (detail) => ({ kind: 'write', detail });

describe('createJobSteps', () => {
  let published;
  let steps;

  beforeEach(() => {
    vi.useFakeTimers();
    published = [];
    steps = createJobSteps({ publish: (jobId, step) => published.push([jobId, step?.detail ?? null]) });
  });

  afterEach(() => vi.useRealTimers());

  it('keeps the step of each job apart', () => {
    steps.started('a', 't1', write('one'));
    steps.started('b', 't2', write('two'));
    expect(steps.get('a')).toEqual(write('one'));
    expect(steps.get('b')).toEqual(write('two'));
    steps.clear('a');
    expect(steps.get('a')).toBeNull();
    expect(steps.get('b')).toEqual(write('two'));
  });

  it('shows only the newest of steps that follow each other faster than a card can be read', () => {
    for (const name of ['one', 'two', 'three']) {
      steps.started('a', name, write(name));
      vi.advanceTimersByTime(100);
      steps.finished('a', name);
    }
    expect(published).toEqual([['a', 'one']]);
    vi.advanceTimersByTime(MIN_STEP_MS);
    expect(published).toEqual([['a', 'one'], ['a', 'three']]);
  });

  it('holds a step over the pause between two tools and drops it when the job goes on without one', () => {
    steps.started('a', 't1', write('one'));
    vi.advanceTimersByTime(MIN_STEP_MS);
    steps.finished('a', 't1');
    vi.advanceTimersByTime(STEP_LINGER_MS - 1);
    steps.started('a', 't2', write('two'));
    vi.advanceTimersByTime(STEP_LINGER_MS * 10);
    expect(published).toEqual([['a', 'one'], ['a', 'two']]);
    steps.finished('a', 't2');
    vi.advanceTimersByTime(STEP_LINGER_MS);
    expect(published.at(-1)).toEqual(['a', null]);
  });

  it('goes back to the tool that still runs when a parallel one ends', () => {
    steps.started('a', 'long', write('long'));
    vi.advanceTimersByTime(MIN_STEP_MS);
    steps.started('a', 'short', write('short'));
    vi.advanceTimersByTime(MIN_STEP_MS);
    steps.finished('a', 'short');
    expect(steps.get('a')).toEqual(write('long'));
  });

  it('lets go of tools whose end never arrived once the model takes a new step', () => {
    steps.started('a', 'lost', write('lost'));
    steps.allFinished('a');
    vi.advanceTimersByTime(STEP_LINGER_MS);
    expect(steps.get('a')).toBeNull();
  });

  it('publishes nothing after the job was cleared', () => {
    steps.started('a', 't1', write('one'));
    steps.finished('a', 't1');
    steps.clear('a');
    vi.advanceTimersByTime(STEP_LINGER_MS * 2);
    expect(published).toEqual([['a', 'one']]);
  });
});

import { describe, expect, it } from 'vitest';

import { mainSessionFor } from './main-session.js';

const tree = {
  worker: 'job',
  job: 'main-session',
  'main-session': null,
  'brain-job': 'brain',
  'brain-job-worker': 'brain-job',
  brain: 'home',
  'old-brain-job': 'old-brain',
  'old-brain-job-worker': 'old-brain-job',
  'old-brain': 'home',
  delegated: 'home',
  'delegated-worker': 'delegated',
  home: null,
};
const brains = new Set(['brain', 'old-brain']);
const route = (sessionId) =>
  mainSessionFor({ sessionId, parentOf: async (id) => tree[id] ?? null, isHome: (id) => id === 'home', isBrain: async (id) => brains.has(id) });

describe('mainSessionFor', () => {
  it('sends to the top of a worker\'s parent chain, not to the worker', async () => {
    expect(await route('worker')).toBe('main-session');
    expect(await route('job')).toBe('main-session');
    expect(await route('main-session')).toBe('main-session');
  });

  it('stops below a brain session, so a job the brain started is the main session of its workers', async () => {
    expect(await route('brain-job')).toBe('brain-job');
    expect(await route('brain-job-worker')).toBe('brain-job');
  });

  it('stops below a brain session of an earlier call', async () => {
    expect(await route('old-brain-job')).toBe('old-brain-job');
    expect(await route('old-brain-job-worker')).toBe('old-brain-job');
  });

  it('stops below the Vega group for a delegated job', async () => {
    expect(await route('delegated-worker')).toBe('delegated');
  });
});

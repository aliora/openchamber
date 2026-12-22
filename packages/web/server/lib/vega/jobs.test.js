import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createJobStore } from './jobs.js';

const tempPath = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-jobs-')), 'vega', 'jobs.json');

describe('createJobStore', () => {
  it('tracks a job through running, waiting and done, and summarizes in Turkish', () => {
    let clock = 1000;
    const store = createJobStore({ now: () => clock });
    const changes = [];
    store.onChange((jobs) => changes.push(jobs.length));

    expect(store.summary()).toBe('Takipte iş yok.');
    const gate = store.add({ hostId: 'pi5', hostLabel: 'Pi5', sessionId: 's-1', title: 'Gate logları' });
    const build = store.add({ hostId: 'local', hostLabel: 'Mac', sessionId: 's-2', title: 'Build' });
    expect(gate).toMatchObject({ status: 'running', startedAt: 1000 });

    const pending = { id: 'p-1', jobId: build.id, kind: 'permission', title: 'bash: ls', detail: 'ls', critical: false };
    store.setPending(build.id, pending);
    expect(store.get(build.id)).toMatchObject({ status: 'waiting', pending });
    expect(store.summary()).toBe('1 iş sürüyor: Gate logları (Pi5); 1 iş cevap bekliyor: Build (Mac).');

    store.setPending(build.id, null);
    expect(store.get(build.id).pending).toBeUndefined();
    clock = 5000;
    store.update(gate.id, { status: 'done' });
    expect(store.get(gate.id).endedAt).toBe(5000);
    expect(store.findBySession('pi5', 's-1').id).toBe(gate.id);
    expect(store.findBySession('local', 's-1')).toBeUndefined();
    expect(store.summary()).toBe('1 iş sürüyor: Build (Mac); 1 bitti: Gate logları (Pi5).');
    expect(changes).toEqual([1, 2, 2, 2, 2]);
  });

  it('persists every change atomically and reloads it after a restart', () => {
    const persistPath = tempPath();
    const first = createJobStore({ persistPath });
    const job = first.add({ hostId: 'pi5', hostLabel: 'Pi5', sessionId: 's-1', title: 'Gate' });
    first.update(job.id, { status: 'error' });

    const second = createJobStore({ persistPath });
    expect(second.list()).toEqual([expect.objectContaining({ id: job.id, status: 'error' })]);
    expect(fs.statSync(persistPath).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(path.dirname(persistPath))).toEqual(['jobs.json']);
  });

  it('moves an unreadable file aside instead of overwriting it', () => {
    const persistPath = tempPath();
    fs.mkdirSync(path.dirname(persistPath), { recursive: true });
    fs.writeFileSync(persistPath, '{not json');

    const store = createJobStore({ persistPath });

    expect(store.list()).toEqual([]);
    expect(fs.readdirSync(path.dirname(persistPath)).some((name) => name.startsWith('jobs.json.corrupt-'))).toBe(true);
  });

  it('rejects updates to unknown jobs', () => {
    const store = createJobStore();
    expect(() => store.update('nope', { status: 'done' })).toThrow('unknown job: nope');
  });
});

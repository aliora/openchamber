import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createVegaHome } from './vega-home.js';

const fakeHosts = () => {
  const parents = new Map();
  let created = 0;
  return {
    parents,
    execute: vi.fn(async (hostId, action) => {
      if (action === 'projects.list') {
        if (hostId === 'msi') return { projects: [{ path: 'C:\\Users\\dev\\Documents\\agentdocs' }] };
        return { projects: hostId === 'pi5' ? [{ path: '/srv' }, { path: '/srv/gate' }] : [] };
      }
      throw new Error(`unexpected ${action}`);
    }),
    createGroupSession: vi.fn(async (hostId) => {
      created += 1;
      const id = `${hostId}-home-${created}`;
      parents.set(id, null);
      return id;
    }),
    sessionParent: vi.fn(async (hostId, sessionId) => {
      if (!parents.has(sessionId)) throw new Error('Session not found');
      return parents.get(sessionId);
    }),
    setSessionParent: vi.fn(async (hostId, sessionId, parentID) => parents.set(sessionId, parentID)),
  };
};

const homeFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-home-')), 'vega', 'homes.json');

describe('createVegaHome', () => {
  it('matches Windows project folders whatever the separator or drive letter case, so a project keeps one group', async () => {
    const hosts = fakeHosts();
    const home = createVegaHome({ hosts, file: homeFile() });
    const groups = new Set([
      await home.homeFor('msi', 'C:\\Users\\dev\\Documents\\agentdocs'),
      await home.homeFor('msi', 'C:\\Users\\dev\\Documents\\agentdocs\\sub'),
      await home.homeFor('msi', 'C:/Users/dev/Documents/agentdocs/sub2'),
      await home.homeFor('msi', 'c:\\Users\\dev\\Documents\\agentdocs\\sub3\\'),
    ]);
    expect(groups.size).toBe(1);
    expect(hosts.createGroupSession).toHaveBeenCalledWith('msi', { directory: 'C:\\Users\\dev\\Documents\\agentdocs', title: 'Vega' });
    expect(await home.homeFor('msi', 'C:\\Users\\dev\\Documents\\agentdocs-other')).not.toBe([...groups][0]);
  });

  it('keeps one Vega group per host and project, made once even for parallel calls, and kept across restarts', async () => {
    const hosts = fakeHosts();
    const file = homeFile();
    const home = createVegaHome({ hosts, file });
    const [first, second] = await Promise.all([home.homeFor('pi5', '/srv/gate/app'), home.homeFor('pi5', '/srv/gate')]);
    expect(first).toBe(second);
    expect(hosts.createGroupSession).toHaveBeenCalledTimes(1);
    expect(hosts.createGroupSession).toHaveBeenCalledWith('pi5', { directory: '/srv/gate', title: 'Vega' });
    expect(await home.homeFor('pi5', '/srv/other')).not.toBe(first);
    expect(await home.homeFor('local', '/data/vega')).toBe('local-home-3');
    expect(hosts.createGroupSession).toHaveBeenLastCalledWith('local', { directory: '/data/vega', title: 'Vega' });

    const restarted = createVegaHome({ hosts, file });
    expect(await restarted.homeFor('pi5', '/srv/gate')).toBe(first);
    expect(hosts.createGroupSession).toHaveBeenCalledTimes(3);
    expect(restarted.isHome('pi5', first)).toBe(true);
    expect(restarted.isHome('local', first)).toBe(false);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('opens a new group when the stored one was deleted', async () => {
    const hosts = fakeHosts();
    const home = createVegaHome({ hosts, file: homeFile() });
    const first = await home.homeFor('pi5', '/srv/gate');
    hosts.parents.delete(first);
    expect(await home.homeFor('pi5', '/srv/gate')).not.toBe(first);
  });

  it('moves an older Vega session under its group once and leaves one already there', async () => {
    const hosts = fakeHosts();
    const home = createVegaHome({ hosts, file: homeFile() });
    hosts.parents.set('mgr-old', null);
    await home.adopt('local', 'mgr-old', '/data/vega');
    const group = hosts.parents.get('mgr-old');
    expect(home.isHome('local', group)).toBe(true);
    await home.adopt('local', 'mgr-old', '/data/vega');
    expect(hosts.setSessionParent).toHaveBeenCalledTimes(1);
  });
});

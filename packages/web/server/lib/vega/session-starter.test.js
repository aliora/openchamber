import { describe, expect, it, vi } from 'vitest';

import { createSessionComposer } from './session-composer.js';
import { createSessionStarter } from './session-starter.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const HAIKU = { providerID: 'claude', id: 'haiku' };
const ASK = { hostId: 'pi5', sessionId: ID, directory: '/iş', model: HAIKU, effort: 'low', permissionMode: 'manual', accountId: 'a-1' };
const fail = (status, message) => Object.assign(new Error(`Pi5: ${message}`), { status });

/** A machine with one project, two Claude accounts of which one is signed in, and git. */
const setup = ({ defaultPermissionMode = 'manual', isRepository = true, change = (session) => session } = {}) => {
  const sessions = new Map();
  const copies = isRepository ? [{ name: 'iş', branch: 'main', path: '/iş' }] : [];
  const machine = { sessions, copies, copyStates: [{ status: 'ready' }], accountsSupported: true, engineState: 'ready' };
  const hosts = {
    getJson: vi.fn(async (_host, route) => {
      if (route === '/api/engines/controls') {
        return { data: [{ engine: 'claude', providerID: 'claude', defaultPermissionMode, permissionModes: [{ id: 'manual', tier: 'ask' }, { id: 'bypassPermissions', tier: 'full', dangerous: true }] }] };
      }
      if (route.startsWith('/api/model/default')) return { data: { providerID: 'claude', id: 'sonnet' } };
      if (route.startsWith('/api/model')) return { data: [{ ...HAIKU, name: 'Haiku' }] };
      if (route === '/api/engines/readiness') return { data: [{ engine: 'claude', state: machine.engineState }] };
      if (route === '/api/engines/claude/accounts') return { supported: machine.accountsSupported, data: [{ id: 'a-1', label: 'İş' }, { id: 'a-2', label: 'Ev', isDefault: true }] };
      if (route.endsWith('/auth/status')) return { loggedIn: route.includes('a-1') };
      if (route === '/api/config/settings') return machine.settings ?? {};
      if (route.startsWith('/api/git/check')) return { isGitRepository: isRepository };
      if (route.startsWith('/api/git/worktrees/bootstrap-status')) return machine.copyStates.length > 1 ? machine.copyStates.shift() : machine.copyStates[0];
      if (route.startsWith('/api/git/worktrees')) return copies;
      throw new Error(`unexpected ${route}`);
    }),
    execute: vi.fn(async () => ({ projects: [{ id: 'p', path: '/iş', label: 'İş' }, { id: 'q', path: 'C:\\kod\\oyun' }] })),
    readSession: vi.fn(async (_host, id) => {
      if (!sessions.has(id)) throw fail(404, 'Session not found');
      return sessions.get(id);
    }),
    openSession: vi.fn(async (_host, session) => {
      const made = change({ ...session });
      sessions.set(session.id, made);
      return made;
    }),
    deleteSession: vi.fn(async (_host, id) => void sessions.delete(id)),
    createWorktree: vi.fn(async (_host, _directory, name) => {
      const copy = { name, branch: name, path: `/kopya/${name}` };
      copies.push(copy);
      return copy;
    }),
  };
  const timers = { setTimeout: (run, delay) => (delay > 1000 ? 0 : setImmediate(run)), clearTimeout: () => {} };
  const composer = createSessionComposer({ hosts, timers });
  return { machine, hosts, starter: createSessionStarter({ hosts, composer, timers }) };
};

describe('a new session', () => {
  it('opens with the project, model, account and mode it was asked for', async () => {
    const { starter, hosts, machine } = setup();
    await starter.start(ASK);
    expect(hosts.openSession).toHaveBeenCalledExactlyOnceWith('pi5', { id: ID, location: { directory: '/iş' }, model: HAIKU, effort: 'low', permissionMode: 'manual', accountId: 'a-1' });
    expect(machine.sessions.size).toBe(1);
  });

  it('is one session for two taps at once and for a later try', async () => {
    const { starter, hosts } = setup();
    await Promise.all([starter.start(ASK), starter.start(ASK)]);
    await starter.start(ASK);
    expect(hosts.openSession).toHaveBeenCalledOnce();
  });

  it('is not opened while the machine cannot say whether it has it', async () => {
    const { starter, hosts } = setup();
    hosts.readSession.mockRejectedValueOnce(fail(500, 'disk'));
    await expect(starter.start(ASK)).rejects.toThrow('disk');
    expect(hosts.openSession).not.toHaveBeenCalled();
    // A failure is not remembered.
    await starter.start(ASK);
    expect(hosts.openSession).toHaveBeenCalledOnce();
  });

  it('takes no id but a UUID, no foreign folder and no unknown model', async () => {
    const { starter, hosts } = setup();
    for (const sessionId of [undefined, 'ses_1', '../x', ID.toUpperCase()]) await expect(starter.start({ ...ASK, sessionId })).rejects.toThrow('kimliği');
    for (const directory of [undefined, '/', '/iş/../etc']) await expect(starter.start({ ...ASK, directory })).rejects.toMatchObject({ isShown: true });
    await expect(starter.start({ ...ASK, model: { providerID: 'claude', id: 'yok' } })).rejects.toThrow('tanımıyor');
    await expect(starter.start({ ...ASK, model: undefined })).rejects.toThrow('tanımıyor');
    expect(hosts.openSession).not.toHaveBeenCalled();
  });
});

describe('the account of a new session', () => {
  it('has to be signed in, also when it is the machine\'s default', async () => {
    const { starter, hosts } = setup();
    for (const accountId of ['a-2', undefined]) {
      await expect(starter.start({ ...ASK, accountId })).rejects.toMatchObject({ isShown: true, message: 'Claude · Ev hesabı oturum açmamış; önce o makinede giriş yap.' });
    }
    await expect(starter.start({ ...ASK, accountId: 'silinmiş' })).rejects.toThrow('yok');
    expect(hosts.openSession).not.toHaveBeenCalled();
  });

  it('is never another one than asked for: such a session is taken back', async () => {
    for (const change of [(session) => ({ ...session, accountId: 'a-2' }), (session) => ({ ...session, permissionMode: 'bypassPermissions' })]) {
      const { starter, hosts, machine } = setup({ change });
      await expect(starter.start(ASK)).rejects.toThrow('açılmadı');
      expect(hosts.deleteSession).toHaveBeenCalledExactlyOnceWith('pi5', ID);
      expect(machine.sessions.size).toBe(0);
    }
  });

  it('is the engine\'s own sign-in where the engine has no separate accounts', async () => {
    const { starter, machine, hosts } = setup();
    Object.assign(machine, { accountsSupported: false, engineState: 'signed-out' });
    await expect(starter.start({ ...ASK, accountId: undefined })).rejects.toThrow('oturum açmamış');
    machine.engineState = 'ready';
    await starter.start({ ...ASK, accountId: undefined });
    expect(hosts.openSession).toHaveBeenCalledOnce();
  });
});

describe('a new session that works unasked', () => {
  it('needs the face, also when the machine\'s default mode is such a one', async () => {
    const { starter, hosts } = setup({ defaultPermissionMode: 'bypassPermissions' });
    for (const ask of [{ permissionMode: 'bypassPermissions' }, { permissionMode: undefined }, { permissionMode: 'bypassPermissions', method: 'button' }]) {
      await expect(starter.start({ ...ASK, ...ask })).rejects.toThrow('Face ID');
    }
    expect(hosts.openSession).not.toHaveBeenCalled();
    await starter.start({ ...ASK, permissionMode: 'bypassPermissions', method: 'faceid' });
    expect(hosts.openSession).toHaveBeenCalledOnce();
  });
});

describe('a separate working copy', () => {
  it('is made once, waited for and found again by a second try', async () => {
    const { starter, hosts, machine } = setup();
    machine.copyStates = [{ status: 'pending' }, { status: 'pending' }, { status: 'ready' }];
    hosts.openSession.mockRejectedValueOnce(new Error('Pi5 is unreachable'));
    await expect(starter.start({ ...ASK, isSeparate: true })).rejects.toThrow('unreachable');
    await starter.start({ ...ASK, isSeparate: true });
    expect(hosts.createWorktree).toHaveBeenCalledExactlyOnceWith('pi5', '/iş', 'vega-0f8fad5b');
    expect(hosts.openSession).toHaveBeenLastCalledWith('pi5', expect.objectContaining({ location: { directory: '/kopya/vega-0f8fad5b' } }));
  });

  it('that fails, or a project without git, opens no session', async () => {
    const broken = setup();
    broken.machine.copyStates = [{ status: 'failed', error: 'disk dolu' }];
    await expect(broken.starter.start({ ...ASK, isSeparate: true })).rejects.toThrow('disk dolu');
    const plain = setup({ isRepository: false });
    await expect(plain.starter.start({ ...ASK, isSeparate: true })).rejects.toThrow('git deposu değil');
    for (const { hosts } of [broken, plain]) expect(hosts.openSession).not.toHaveBeenCalled();
  });

  it('is not made for a session that could not open', async () => {
    const { starter, hosts } = setup();
    await expect(starter.start({ ...ASK, isSeparate: true, accountId: 'a-2' })).rejects.toThrow('oturum açmamış');
    expect(hosts.createWorktree).not.toHaveBeenCalled();
  });
});

describe('the places of a machine', () => {
  it('are its projects, with the model it starts with', async () => {
    const { starter, machine } = setup();
    expect(await starter.places({ hostId: 'pi5' })).toEqual({
      type: 'session.places', hostId: 'pi5', ok: true, projects: [{ path: '/iş', label: 'İş' }, { path: 'C:\\kod\\oyun', label: 'oyun' }], model: { providerID: 'claude', id: 'sonnet' },
    });
    machine.settings = { defaultModel: 'openai/gpt/5' };
    expect((await starter.places({ hostId: 'pi5' })).model).toEqual({ providerID: 'openai', id: 'gpt/5' });
  });
});

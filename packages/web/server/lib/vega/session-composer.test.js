import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAttachmentStore } from '../engine/attachments.js';
import { describeMode } from './composer-words.js';
import { createMediaStore } from './media-store.js';
import { createSessionComposer } from './session-composer.js';

const MODES = [
  { id: 'manual', tier: 'ask', dangerous: false },
  { id: 'acceptEdits', tier: 'edits', dangerous: false },
  { id: 'bypassPermissions', tier: 'full', dangerous: true },
];
const HERE = { hostId: 'pi5', sessionId: 'ses_1' };
const DEVICE = { app: 'mobile', name: 'Telefon' };
const fail = (status, message, tag) => Object.assign(new Error(`Pi5: ${message}`), { status, tag });

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'composer-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** A machine with one session, its queue and the engine's own attachment store. */
const setup = ({ active = {}, hasQueue = true } = {}) => {
  const session = { id: 'ses_1', engine: 'claude', model: { providerID: 'claude', id: 'haiku' }, effort: 'low', permissionMode: 'manual', directory: '/iş', accountId: 'a-1', accountLabel: 'İş' };
  const items = [];
  const prompts = [];
  const machine = { active, session, items, prompts, sendingId: null, maxFile: undefined };
  const store = createAttachmentStore({ root: path.join(root, 'machine') });
  const hosts = {
    labelOf: () => 'Pi5',
    has: () => true,
    getJson: vi.fn(async (_host, route) => {
      if (route === '/api/engines/controls') {
        return { data: [
          { engine: 'claude', providerID: 'claude', defaultPermissionMode: 'manual', defaultEffort: 'high', permissionModes: MODES },
          { engine: 'codex', providerID: 'openai', defaultPermissionMode: 'never', defaultEffort: null, permissionModes: [{ id: 'yeni', tier: 'full' }] },
        ] };
      }
      if (route.startsWith('/api/model')) return { data: [{ id: 'haiku', providerID: 'claude', name: 'Haiku', variants: [{ id: 'low' }, { id: 'ultra' }] }, { id: 'gpt', providerID: 'openai', name: 'GPT' }] };
      if (route === '/api/engines/readiness') return { data: [{ engine: 'claude', state: 'ready' }] };
      if (route === '/api/engines/claude/accounts') return { data: [{ id: 'a-1', label: 'İş', isDefault: true }, { id: 'a-2', label: 'Ev' }] };
      if (route.endsWith('/auth/status')) return { loggedIn: route.includes('a-1') };
      if (route === '/api/session/active') return { data: machine.active };
      if (route.includes('/message/')) {
        if (prompts.some(({ id }) => route.endsWith(id))) return { data: {} };
        throw fail(404, 'no message');
      }
      throw new Error(`unexpected ${route}`);
    }),
    readSession: vi.fn(async () => ({ ...session })),
    patchSession: vi.fn(async (_host, _id, patch) => void Object.assign(session, Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)))),
    setSessionModel: vi.fn(async () => {}),
    setSessionAccount: vi.fn(async (_host, _id, accountId) => {
      if (accountId !== 'a-1') throw fail(400, 'Sign in to the Claude account "Ev" first');
    }),
    readQueue: vi.fn(async () => {
      if (!hasQueue) throw fail(404, 'Not found');
      return { items: [...items], sendingId: machine.sendingId };
    }),
    queueMessage: vi.fn(async (_host, _id, _directory, item) => void items.push({ id: `q-${items.length + 1}`, ...item })),
    unqueueMessage: vi.fn(async (_host, _id, itemId) => {
      if (machine.sendingId === itemId) throw fail(409, 'sending');
      items.splice(items.findIndex(({ id }) => id === itemId), 1);
    }),
    sendQueuedNow: vi.fn(async () => {}),
    promptSession: vi.fn(async (_host, _id, prompt) => {
      if (prompts.some(({ id }) => id === prompt.id)) throw fail(409, 'exists', 'ConflictError');
      prompts.push(prompt);
    }),
    beginAttachment: vi.fn(async (_host, file) => store.begin(file)),
    putAttachment: vi.fn(async (_host, id, offset, bytes) => store.append(id, offset, Readable.from([Buffer.from(bytes)]))),
  };
  const media = createMediaStore({ dir: path.join(root, 'bridge'), hosts, locate: () => null });
  const timers = { setTimeout: (run) => setImmediate(run) };
  const upload = async (name, bytes) => {
    const { id } = await media.begin({ name, size: bytes.length });
    await media.append(id, 0, Readable.from([bytes]));
    return id;
  };
  return { machine, hosts, media, upload, store, composer: createSessionComposer({ hosts, media, timers }) };
};

describe('what a machine offers', () => {
  it('is told from its own list, with an unknown effort and mode still shown', async () => {
    const { composer } = setup();
    const { engines } = await composer.options({ hostId: 'pi5', directory: '/iş' });
    expect(engines[0]).toMatchObject({ id: 'claude', label: 'Claude', state: 'ready', defaultMode: 'manual', models: [{ id: 'haiku', efforts: [{ id: 'low', label: 'Düşük' }, { id: 'ultra', label: 'ultra' }] }] });
    expect(engines[0].modes.map(({ isRisky }) => isRisky)).toEqual([false, false, true]);
    expect(engines[1]).toMatchObject({ state: 'unknown', modes: [{ id: 'yeni', label: 'Sormadan çalış', isRisky: true }], models: [{ id: 'gpt', efforts: [] }] });
  });

  it('takes a mode whose machine says nothing about it for one that asks nobody', () => {
    expect(describeMode('claude', { id: 'x' })).toMatchObject({ isRisky: true, label: 'Sormadan çalış' });
  });

  it('names the accounts and which are signed in', async () => {
    const { composer } = setup();
    expect((await composer.accounts({ hostId: 'pi5', engine: 'claude' })).accounts).toEqual([
      { id: 'a-1', label: 'İş', isDefault: true, isSignedIn: true },
      { id: 'a-2', label: 'Ev', isDefault: false, isSignedIn: false },
    ]);
  });
});

describe('a choice', () => {
  it('is kept by the session\'s machine and read back from it', async () => {
    const { composer } = setup();
    await composer.choose({ ...HERE, model: { providerID: 'claude', id: 'opus' }, effort: 'high' });
    await composer.choose({ ...HERE, permissionMode: 'acceptEdits' });
    expect(await composer.read(HERE)).toMatchObject({ model: { id: 'opus' }, effort: { id: 'high', label: 'Yüksek' }, mode: { id: 'acceptEdits', isRisky: false }, account: { id: 'a-1', label: 'İş' }, queue: [] });
  });

  it('of working unasked needs the face; without it the old mode stays', async () => {
    const { composer, hosts, machine } = setup();
    for (const method of [undefined, 'button', 'voice']) {
      await expect(composer.choose({ ...HERE, permissionMode: 'bypassPermissions', method })).rejects.toMatchObject({ isShown: true });
    }
    expect(hosts.patchSession).not.toHaveBeenCalled();
    expect(machine.session.permissionMode).toBe('manual');
    await composer.choose({ ...HERE, permissionMode: 'bypassPermissions', method: 'faceid' });
    expect(machine.session.permissionMode).toBe('bypassPermissions');
  });

  it('the machine does not know or did not take is an error', async () => {
    const { composer, hosts } = setup();
    await expect(composer.choose({ ...HERE, permissionMode: 'uydurma', method: 'faceid' })).rejects.toThrow('tanımıyor');
    await expect(composer.choose({ ...HERE, model: { providerID: 'yok', id: 'x' } })).rejects.toThrow('tanımıyor');
    hosts.patchSession.mockResolvedValue();
    await expect(composer.choose({ ...HERE, permissionMode: 'acceptEdits' })).rejects.toThrow('eskisi duruyor');
  });

  it('of another engine goes the way that can change it', async () => {
    const { composer, hosts } = setup();
    await composer.choose({ ...HERE, model: { providerID: 'openai', id: 'gpt' }, effort: 'high' });
    expect(hosts.setSessionModel).toHaveBeenCalledWith('pi5', 'ses_1', { providerID: 'openai', id: 'gpt', variant: 'high' });
    expect(hosts.patchSession).not.toHaveBeenCalled();
  });

  it('of an account that is signed out says so', async () => {
    const { composer } = setup();
    await expect(composer.choose({ ...HERE, accountId: 'a-2' })).rejects.toThrow('oturum açmamış');
  });
});

describe('a message', () => {
  const say = (composer, messageId, extra) => composer.send({ ...HERE, messageId, text: messageId, ...extra }, DEVICE);

  it('goes straight to an idle session and to one with only background work', async () => {
    const { composer, machine, hosts } = setup();
    expect(await say(composer, 'msg_1')).toEqual({});
    machine.active = { ses_1: { type: 'running', background: true } };
    expect(await say(composer, 'msg_2')).toEqual({});
    expect(machine.prompts.map(({ id }) => id)).toEqual(['msg_1', 'msg_2']);
    expect(hosts.queueMessage).not.toHaveBeenCalled();
  });

  it('waits on the machine while the session runs, in order, once per id', async () => {
    const { composer, machine } = setup({ active: { ses_1: { type: 'running' } } });
    expect(await say(composer, 'msg_1')).toEqual({ isQueued: true });
    await Promise.all([say(composer, 'msg_2'), say(composer, 'msg_2')]);
    await say(composer, 'msg_1');
    expect((await composer.read(HERE)).queue).toMatchObject([{ id: 'q-1', messageId: 'msg_1', text: 'msg_1', isSending: false }, { id: 'q-2', messageId: 'msg_2' }]);
    expect(machine.items[0]).toMatchObject({ sendConfig: { providerID: 'claude', modelID: 'haiku', variant: 'low' }, origin: { device: DEVICE } });
  });

  it('does not overtake one that still waits in a session that just became idle', async () => {
    const { composer, machine } = setup();
    machine.items.push({ id: 'q-1', content: 'önce' });
    expect(await say(composer, 'msg_2')).toEqual({ isQueued: true });
  });

  it('that already reached the session is not queued after the server started again', async () => {
    const { composer, machine } = setup({ active: { ses_1: { type: 'running' } } });
    machine.prompts.push({ id: 'msg_1' });
    expect(await say(composer, 'msg_1')).toEqual({});
    expect(machine.items).toEqual([]);
  });

  it('is refused when the queue is full, as the machine would drop the oldest', async () => {
    const { composer, machine, hosts } = setup();
    machine.items.push(...Array.from({ length: 20 }, (_, index) => ({ id: `q-${index}`, content: 'x' })));
    await expect(say(composer, 'msg_1')).rejects.toThrow('Sırada 20 mesaj var');
    expect(hosts.queueMessage).not.toHaveBeenCalled();
  });

  it('goes into the running turn of a machine that has no queue', async () => {
    const { composer, machine } = setup({ active: { ses_1: { type: 'running' } }, hasQueue: false });
    expect(await say(composer, 'msg_1')).toEqual({});
    expect(machine.prompts).toHaveLength(1);
  });

  it('that waits can be deleted or sent now, unless it is gone or on its way', async () => {
    const { composer, machine, hosts } = setup({ active: { ses_1: { type: 'running' } } });
    await say(composer, 'msg_1');
    await say(composer, 'msg_2');
    await composer.unqueue({ ...HERE, itemId: 'q-1' });
    expect(machine.items.map(({ messageId }) => messageId)).toEqual(['msg_2']);
    await expect(composer.unqueue({ ...HERE, itemId: 'q-1' })).rejects.toThrow('artık sırada değil');
    machine.sendingId = 'q-2';
    await expect(composer.unqueue({ ...HERE, itemId: 'q-2' })).rejects.toThrow('şu an gönderiliyor');
    await composer.sendNow({ ...HERE, itemId: 'q-2' });
    expect(hosts.sendQueuedNow).toHaveBeenCalledWith('pi5', 'ses_1', 'q-2');
  });

  it('that is empty, or has no id of its own, is refused', async () => {
    const { composer } = setup();
    await expect(say(composer, '../x')).rejects.toThrow();
    await expect(composer.send({ ...HERE, messageId: 'msg_1', text: ' ' }, DEVICE)).rejects.toThrow();
  });
});

describe('a file with a message', () => {
  const sum = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  const withFiles = (composer, attachments) => composer.send({ ...HERE, messageId: 'msg_1', text: '', attachments }, DEVICE);
  const stored = () => fs.readdirSync(path.join(root, 'machine', 'uploads')).map((id) => path.join(root, 'machine', 'uploads', id, 'data'));

  it('of 20 MB goes on where a cut line left it and arrives whole', async () => {
    const { composer, hosts, upload, machine } = setup();
    const bytes = crypto.randomBytes(20 * 1024 * 1024 + 7);
    const put = hosts.putAttachment.getMockImplementation();
    let calls = 0;
    hosts.putAttachment.mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('Pi5 is unreachable: cut');
      const answer = await put(...args);
      // This part arrives, its answer does not.
      if (calls === 4) throw new Error('Pi5 is unreachable: cut');
      return answer;
    });
    await withFiles(composer, [await upload('kayıt.bin', bytes)]);
    expect(hosts.beginAttachment).toHaveBeenCalledTimes(1);
    expect(hosts.putAttachment.mock.calls.filter(([, , offset]) => offset === 0)).toHaveLength(1);
    expect(stored().map((file) => sum(fs.readFileSync(file)))).toEqual([sum(bytes)]);
    expect(machine.prompts[0].files).toMatchObject([{ name: 'kayıt.bin', uri: expect.stringMatching(/^openchamber-attachment:/) }]);
  });

  it('cannot be written outside its folder by its name', async () => {
    const { composer, upload, store, machine } = setup();
    const names = ['../../../kaçak.txt', '/etc/kaçak.txt', '..\\..\\kaçak.txt', '..', 'a/../../kaçak.txt'];
    const ids = [];
    for (const name of names) ids.push(await upload(name, Buffer.from(name)));
    await withFiles(composer, ids);
    const everything = fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
    expect(fs.readdirSync(root).sort()).toEqual(['bridge', 'machine']);
    expect(everything.filter((file) => path.basename(file) === 'data')).toHaveLength(names.length);
    const claimed = await store.claim('ses_1', machine.prompts[0].files);
    for (const file of claimed) expect(path.dirname(path.dirname(file.path))).toBe(path.join(root, 'machine', 'sessions', 'ses_1'));
    expect(fs.existsSync(path.join(root, '..', 'kaçak.txt'))).toBe(false);
  });

  it('too large for the machine, or not on this server, is said and nothing is sent', async () => {
    const { composer, hosts, upload } = setup();
    const id = await upload('büyük.bin', Buffer.from('x'));
    hosts.beginAttachment.mockRejectedValue(fail(413, 'too large'));
    await expect(withFiles(composer, [id])).rejects.toThrow('çok büyük');
    hosts.beginAttachment.mockRejectedValue(fail(404, 'Not found'));
    await expect(withFiles(composer, [id])).rejects.toThrow('dosya almıyor');
    await expect(withFiles(composer, ['yok'])).rejects.toThrow('yeniden ekle');
    expect(hosts.promptSession).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';

import { createSessionPanel } from './session-panel.js';

const FORM = { id: 'f-1', sessionID: 'ses_1' };
const PERMISSION = { id: 'p-1', sessionID: 'ses_1' };

const setup = ({ forms = [], permissions = [], rows = [{ id: 'ses_1', directory: '/iş' }], down = false } = {}) => {
  const waiting = { forms, permissions };
  const hosts = {
    has: (id) => id === 'msi',
    labelOf: () => 'MSI',
    getJson: vi.fn(async (_host, route) => {
      if (down) throw new Error('MSI is unreachable: fetch failed');
      return { data: route.startsWith('/api/form') ? waiting.forms : waiting.permissions };
    }),
    execute: vi.fn(async () => ({ messages: [{ text: 'İlk söz.' }, { text: '' }, { text: `${'a'.repeat(700)}son` }] })),
  };
  const reply = vi.fn(async () => {
    waiting.forms = [];
    waiting.permissions = [];
  });
  const showImage = vi.fn(async () => ({ item: { id: 'm-1', kind: 'image' } }));
  const panel = createSessionPanel({
    hosts,
    rowOf: async (_host, sessionId) => {
      if (down) throw new Error('MSI is unreachable: fetch failed');
      return rows.find(({ id }) => id === sessionId) ?? null;
    },
    describe: { row: () => ({ title: 'Boss tasarımı', status: 'waiting' }), pending: (_host, _session, { kind, id }) => ({ kind, id }), line: (text) => text, text: (text) => text, prompt: (text) => text, step: (name) => name, files: () => [{ name: 'şema', file: '/iş/şema.png' }] },
    reply,
    showImage,
    now: () => 100_000,
    device: { app: 'mobile', name: 'Telefon' },
  });
  return { panel, reply, waiting, hosts, showImage };
};
const HERE = { hostId: 'msi', sessionId: 'ses_1' };

describe('a session opened in the list', () => {
  it('shows its machine, its question and the end of its last words', async () => {
    const { panel, hosts } = setup({ forms: [{ id: 'f-9', sessionID: 'ses_2' }, FORM] });
    const session = await panel.read(HERE);
    expect(session).toMatchObject({ ...HERE, type: 'session', hostLabel: 'MSI', title: 'Boss tasarımı', status: 'waiting', pending: { kind: 'form', id: 'f-1' } });
    expect(session.lines).toEqual(['İlk söz.', expect.stringMatching(/^…a+son$/)]);
    expect(session.lines[1]).toHaveLength(600);
    expect(hosts.getJson).toHaveBeenCalledWith('msi', `/api/form?directory=${encodeURIComponent('/iş')}`);
  });

  it('still opens when its words cannot be read', async () => {
    const { panel, hosts } = setup({ permissions: [PERMISSION] });
    hosts.execute.mockRejectedValue(new Error('no'));
    expect(await panel.read(HERE)).toMatchObject({ pending: { kind: 'permission' }, lines: [] });
  });

  it('says that the machine cannot be reached', async () => {
    const { panel } = setup({ down: true });
    expect(await panel.read(HERE)).toMatchObject({ failed: 'unreachable', message: expect.stringContaining('MSI'), pending: null });
    expect(await panel.answer({ ...HERE, itemId: 'f-1', answers: {} })).toMatchObject({ failed: 'unreachable', answer: { result: 'failed' } });
  });

  it.each([[{ hostId: 'msi', sessionId: 'ses_9' }], [{ hostId: 'yok', sessionId: 'ses_1' }]])('says that %o is not there', async (where) => {
    expect(await setup().panel.read(where)).toMatchObject({ failed: 'missing' });
  });
});

describe('an answer given in the list', () => {
  it('is sent once and the session is read again', async () => {
    const { panel, reply } = setup({ forms: [FORM] });
    const message = { ...HERE, itemId: 'f-1', answers: { q: 'a' } };
    expect(await panel.answer(message)).toMatchObject({ pending: null, answer: { itemId: 'f-1', result: 'sent' } });
    expect(reply).toHaveBeenCalledTimes(1);
    expect(await panel.answer(message)).toMatchObject({ answer: { result: 'gone' } });
    expect(reply).toHaveBeenCalledTimes(1);
  });

  it('says so when somebody else answered first', async () => {
    const { panel, reply, waiting } = setup({ permissions: [PERMISSION] });
    reply.mockImplementation(async () => {
      waiting.permissions = [];
      throw new Error('MSI: Pending permission request not found');
    });
    expect(await panel.answer({ ...HERE, itemId: 'p-1', decision: 'approve' })).toMatchObject({ answer: { result: 'gone', message: expect.stringContaining('başka yerden') } });
  });

  it('that was refused leaves the request where it is', async () => {
    const { panel, reply } = setup({ forms: [FORM] });
    reply.mockResolvedValue('Cevap boş.');
    expect(await panel.answer({ ...HERE, itemId: 'f-1', answers: {} })).toMatchObject({ pending: { id: 'f-1' }, answer: { result: 'failed', message: 'Cevap boş.' } });
  });

  it.each([
    ['a question never approves a permission', { permissions: [PERMISSION] }, { itemId: 'p-1', answers: { q: 'evet' } }],
    ['an approval never answers a question', { forms: [FORM] }, { itemId: 'f-1', decision: 'approve' }],
  ])('to %s', async (_name, waiting, answer) => {
    const { panel, reply } = setup(waiting);
    expect(await panel.answer({ ...HERE, ...answer })).toMatchObject({ answer: { result: 'failed' } });
    expect(reply).not.toHaveBeenCalled();
  });
});

describe('a session opened as a chat', () => {
  const withWords = (options) => {
    const env = setup(options);
    const waiting = env.hosts.getJson.getMockImplementation();
    env.hosts.getJson.mockImplementation(async (host, route) =>
      route.includes('/message?') ? { data: [{ id: 'msg_1', type: 'user', time: { created: 1 }, text: 'Başla' }], cursor: { next: null } } : waiting(host, route),
    );
    env.hosts.promptSession = vi.fn(async () => ({}));
    env.hosts.interruptSession = vi.fn(async () => ({ interrupted: true }));
    return env;
  };
  const message = { ...HERE, messageId: 'msg_a1', text: 'Devam et' };

  it('brings the messages, the project and what it waits for', async () => {
    const { panel } = withWords({ permissions: [PERMISSION] });
    expect(await panel.readChat(HERE)).toMatchObject({ type: 'session', project: 'iş', status: 'waiting', pending: { id: 'p-1' }, messages: [{ id: 'msg_1', text: 'Başla' }], hasOlder: false });
  });

  it('says so when its messages cannot be read, so the phone keeps the ones it has', async () => {
    const { panel, hosts } = withWords();
    hosts.getJson.mockRejectedValue(new Error('MSI is unreachable: fetch failed'));
    const session = await panel.readChat(HERE);
    expect(session).toMatchObject({ failed: 'unreachable' });
    expect(session.messages).toBeUndefined();
  });

  it('sends a message under the id of the phone, and counts one it already has as sent', async () => {
    const { panel, hosts } = withWords({ rows: [{ id: 'ses_1', directory: '/iş', engine: 'codex' }] });
    expect(await panel.send(message)).toEqual({ type: 'session.done', ...HERE, action: 'send', messageId: 'msg_a1', ok: true });
    expect(hosts.promptSession).toHaveBeenCalledWith('msi', 'ses_1', { id: 'msg_a1', text: 'Devam et', device: { app: 'mobile', name: 'Telefon' } });
    hosts.promptSession.mockRejectedValue(Object.assign(new Error('MSI: The session already has a message msg_a1'), { tag: 'ConflictError' }));
    expect(await panel.send(message)).toMatchObject({ ok: true });
    hosts.promptSession.mockRejectedValue(new Error('MSI is unreachable: fetch failed'));
    expect(await panel.send(message)).toMatchObject({ ok: false, message: expect.stringContaining('MSI') });

    // Another refusal under the same status is no proof that the message is there.
    hosts.promptSession.mockRejectedValue(new Error('MSI: Sign in to this session\'s Codex account before sending a message.'));
    expect(await panel.send(message)).toMatchObject({ ok: false, message: expect.stringMatching(/^Codex hesabının girişi düşmüş/) });
  });

  it('writes to no session that is not there, and nothing empty', async () => {
    const { panel, hosts } = withWords();
    expect(await panel.send({ ...message, sessionId: 'ses_9' })).toMatchObject({ ok: false });
    expect(await panel.send({ ...message, text: ' ' })).toMatchObject({ ok: false });
    expect(await panel.send({ ...message, messageId: undefined })).toMatchObject({ ok: false });
    expect(await panel.stop({ ...HERE, sessionId: 'ses_9' })).toMatchObject({ action: 'stop', ok: false });
    expect(hosts.promptSession).not.toHaveBeenCalled();
    expect(hosts.interruptSession).not.toHaveBeenCalled();
  });

  it('is stopped', async () => {
    const { panel, hosts } = withWords();
    expect(await panel.stop(HERE)).toMatchObject({ action: 'stop', ok: true });
    expect(hosts.interruptSession).toHaveBeenCalledExactlyOnceWith('msi', 'ses_1');
  });

  it.each([
    [{ state: 'idle', outcome: 'interrupted' }, true],
    [{ state: 'idle', updatedAt: 80_000 }, true],
    // A prompt just sent has no turn yet.
    [{ state: 'idle', updatedAt: 99_000 }, false],
    [{ state: 'idle', outcome: 'succeeded' }, false],
    [{ state: 'running', outcome: 'interrupted' }, false],
  ])('with %o and no answer is shown as stopped: %s', async (row, isStopped) => {
    const { panel } = withWords({ rows: [{ id: 'ses_1', directory: '/iş', ...row }] });
    expect((await panel.readChat(HERE)).messages.at(-1).role).toBe(isStopped ? 'assistant' : 'user');
  });

  describe('asked for one of its steps or pictures', () => {
    const withRecord = (record, options) => {
      const env = withWords(options);
      const before = env.hosts.getJson.getMockImplementation();
      env.hosts.getJson.mockImplementation(async (host, route) => (route.endsWith('/message/msg_2') ? { data: record } : before(host, route)));
      return env;
    };
    const step = { ...HERE, messageId: 'msg_2', stepId: 't1', part: 'output' };
    const call = { type: 'tool', id: 't1', name: 'Bash', state: { status: 'completed', input: { command: 'ls' }, content: [{ type: 'text', text: 'x'.repeat(1024 * 1024) }] } };

    it('sends a page of it at a time', async () => {
      const { panel } = withRecord({ type: 'assistant', content: [call] });
      const first = await panel.readStep(step);
      expect(first).toMatchObject({ type: 'session.step', ...step, ok: true, command: 'ls' });
      expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(64 * 1024);
      expect(await panel.readStep({ ...step, from: first.next })).toMatchObject({ ok: true, from: first.next });
      expect(await panel.readStep({ ...step, stepId: 't9' })).toMatchObject({ ok: false, message: expect.stringContaining('adım') });
      expect(await panel.readStep({ ...step, sessionId: 'ses_9' })).toMatchObject({ ok: false });
    });

    it('sends the messages before the ones the phone has', async () => {
      const { panel, hosts } = withWords();
      const rest = hosts.getJson.getMockImplementation();
      const said = (n) => ({ id: `msg_${n}`, type: 'user', time: { created: n }, text: `söz ${n}` });
      hosts.getJson.mockImplementation(async (host, route) => (route.includes('/message?') ? { data: route.includes('cursor=') ? [said(1)] : Array.from({ length: 31 }, (_, n) => said(32 - n)), cursor: { next: route.includes('cursor=') ? null : 'c2' } } : rest(host, route)));
      const chat = await panel.readChat(HERE, { live: true });
      expect(chat).toMatchObject({ hasOlder: true });
      expect(chat.messages[0].id).toBe('msg_3');
      const page = await panel.readOlder({ ...HERE, from: chat.older });
      expect(page).toMatchObject({ type: 'session.older', ...HERE, from: chat.older, ok: true, hasOlder: false, messages: [{ id: 'msg_1' }, { id: 'msg_2' }] });
      expect(page.older).toBeUndefined();
      expect(await panel.readOlder({ ...HERE, from: 'x' })).toMatchObject({ ok: false, message: expect.stringContaining('Eski mesajlar') });
      expect(await panel.readOlder({ ...HERE, sessionId: 'ses_9', from: chat.older })).toMatchObject({ ok: false });
    });

    it('opens the picture at its place', async () => {
      const asked = { ...HERE, messageId: 'msg_2', n: 0 };
      const answer = withRecord({ type: 'assistant', content: [{ type: 'text', text: '![şema](/iş/şema.png)' }] });
      expect(await answer.panel.readImage(asked)).toMatchObject({ type: 'session.image', ...asked, ok: true, item: { id: 'm-1' } });
      expect(answer.showImage).toHaveBeenCalledWith('msi', 'ses_1', { name: 'şema', file: '/iş/şema.png' });
      expect(await answer.panel.readImage({ ...asked, n: 4 })).toMatchObject({ ok: false, message: expect.stringContaining('bulunamadı') });
      const prompt = withRecord({ type: 'user', files: [{ name: 'a.png', source: { uri: '/api/session/ses_1/attachment/f1' } }] });
      await prompt.panel.readImage(asked);
      expect(prompt.showImage).toHaveBeenCalledWith('msi', 'ses_1', { name: 'a.png', file: '/api/session/ses_1/attachment/f1' });
    });
  });
});

describe('a session changed from the list', () => {
  const tree = [
    { id: 'ses_1', time: {} },
    { id: 'child', parentID: 'ses_1', time: { archived: 5 } },
    { id: 'grandchild', parentID: 'child', time: {} },
    { id: 'other', time: {} },
  ];
  const change = (options) => {
    const env = setup(options);
    const calls = [];
    const note = (name) => async (...args) => void calls.push([name, ...args.slice(1)]);
    Object.assign(env.hosts, { renameSession: note('rename'), setSessionNotify: note('notify'), archiveSessions: note('archive'), deleteSession: note('delete') });
    const { getJson } = env.hosts;
    env.hosts.getJson = async (host, route) => (route === '/api/session' ? { data: tree, cursor: {} } : getJson(host, route));
    return { ...env, calls };
  };

  it('gets a new name, but never an empty one', async () => {
    const { panel, calls } = change();
    expect(await panel.rename({ ...HERE, title: '  Yeni \n ad ' })).toMatchObject({ type: 'session.done', action: 'rename', ok: true });
    expect(await panel.rename({ ...HERE, title: '  ' })).toMatchObject({ ok: false, message: expect.stringContaining('boş') });
    expect(calls).toEqual([['rename', 'ses_1', 'Yeni ad']]);
  });

  it('is silenced and heard again', async () => {
    const { panel, calls } = change();
    await panel.mute({ ...HERE, muted: true });
    await panel.mute({ ...HERE, muted: false });
    expect(calls).toEqual([['notify', 'ses_1', false], ['notify', 'ses_1', true]]);
  });

  it('is archived with what is still active below it', async () => {
    const { panel, calls } = change();
    expect(await panel.archive(HERE)).toMatchObject({ action: 'archive', ok: true });
    expect(calls).toEqual([['archive', ['grandchild', 'ses_1']]]);
  });

  it('is deleted with everything below it only when the owner confirmed', async () => {
    const { panel, calls } = change();
    expect(await panel.remove(HERE)).toMatchObject({ action: 'delete', ok: false });
    expect(calls).toEqual([]);
    expect(await panel.remove({ ...HERE, confirmed: true })).toMatchObject({ ok: true });
    expect(calls).toEqual([['delete', 'grandchild'], ['delete', 'child'], ['delete', 'ses_1']]);
  });

  it('stays as it was when it is not on the list', async () => {
    const { panel, calls } = change();
    expect(await panel.remove({ hostId: 'msi', sessionId: 'ses_9', confirmed: true })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });
});

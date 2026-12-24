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
  const panel = createSessionPanel({
    hosts,
    rowOf: async (_host, sessionId) => {
      if (down) throw new Error('MSI is unreachable: fetch failed');
      return rows.find(({ id }) => id === sessionId) ?? null;
    },
    describe: { row: () => ({ title: 'Boss tasarımı', status: 'waiting' }), pending: (_host, _session, { kind, id }) => ({ kind, id }), line: (text) => text },
    reply,
  });
  return { panel, reply, waiting, hosts };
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

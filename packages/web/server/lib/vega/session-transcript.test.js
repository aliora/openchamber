import { describe, expect, it, vi } from 'vitest';

import { readOlder, readTranscript, settledText, toTranscript } from './session-transcript.js';

const plain = { text: (text) => text, prompt: (text) => text };
const user = (id, text, more) => ({ id, type: 'user', time: { created: 1 }, text, ...more });
const said = (id, content, more) => ({ id, type: 'assistant', time: { created: 2, completed: 3 }, content, ...more });
const text = (value) => ({ type: 'text', text: value });
const step = (seconds) => ({ type: 'tool', name: 'Bash', time: { created: 0, completed: seconds * 1000 }, state: {} });

/** A machine whose history is `records`, oldest first, paged as the real one pages it. */
const machine = (records) => ({
  getJson: vi.fn(async (_host, route) => {
    const query = new URL(route, 'http://x').searchParams;
    const start = Number(query.get('cursor') ?? 0);
    const end = start + Number(query.get('limit'));
    return { data: records.toReversed().slice(start, end), cursor: { previous: null, next: end < records.length ? String(end) : null } };
  }),
});

describe('a session as a chat', () => {
  it('shows both sides whole and joins the steps between two texts', () => {
    const long = 'a'.repeat(5000);
    const records = [
      user('msg_1', long, { files: [{ name: 'plan.pdf' }] }),
      said('msg_2', [text('Bakıyorum.'), step(2), { type: 'reasoning', text: 'gizli' }, step(3)], { finish: 'tool-calls' }),
      said('msg_3', [step(1), text('Bitti.')]),
      { id: 'msg_3_idle', type: 'idle', outcome: 'succeeded' },
    ];
    expect(toTranscript(records, plain)).toEqual([
      { id: 'msg_1', role: 'user', at: 1, text: long, files: ['plan.pdf'] },
      { id: 'msg_2', role: 'assistant', at: 2, parts: [{ type: 'text', text: 'Bakıyorum.' }, { type: 'steps', count: 3, seconds: 6 }, text('Bitti.')] },
    ]);
  });

  it('says that a turn failed or was stopped, and leaves out what shows nothing', () => {
    const records = [
      { id: 'syn', type: 'synthetic', text: 'bağlam' },
      said('msg_1', []),
      user('msg_2', 'Dene'),
      said('msg_3', [step(1)], { error: { type: 'x', message: 'fetch failed' } }),
      user('msg_4', 'Yine'),
      said('msg_5', [text('Baş')]),
      { id: 'msg_5_idle', type: 'idle', outcome: 'interrupted' },
    ];
    const chat = toTranscript(records, plain);
    expect(chat.map(({ id }) => id)).toEqual(['msg_2', 'msg_3', 'msg_4', 'msg_5']);
    expect(chat[1].parts[1]).toEqual({ type: 'failure', text: expect.stringContaining('ulaşamıyorum') });
    expect(chat[3].parts.at(-1)).toEqual({ type: 'stopped' });
  });

  it('reads as many pages as the last 30 messages need', async () => {
    const turns = Array.from({ length: 40 }, (_, turn) => [user(`msg_u${turn}`, `soru ${turn}`), ...Array.from({ length: 6 }, (__, part) => said(`msg_a${turn}x${part}`, [step(1)])), said(`msg_z${turn}`, [text('cevap')])]).flat();
    const hosts = machine(turns);
    const { messages, hasOlder } = await readTranscript(hosts, 'msi', 'ses_1', plain);
    expect(messages).toHaveLength(30);
    expect(messages[0]).toMatchObject({ id: 'msg_u25' });
    expect(messages.at(-1).parts).toEqual([{ type: 'steps', count: 6, seconds: 6 }, text('cevap')]);
    expect(hasOlder).toBe(true);
    expect(hosts.getJson.mock.calls.length).toBeGreaterThan(1);
  });

  it('keeps the newest message whole and drops older ones that do not fit', async () => {
    const huge = 'b'.repeat(600 * 1024);
    const { messages, hasOlder } = await readTranscript(machine([user('msg_1', 'eski'), said('msg_2', [text(huge)])]), 'msi', 'ses_1', plain);
    expect(messages).toEqual([expect.objectContaining({ id: 'msg_2', parts: [text(huge)] })]);
    expect(hasOlder).toBe(true);
  });

  describe('read backwards', () => {
    const drawn = { ...plain, step: (name) => name, files: () => [] };
    const turns = (count, steps = 2) =>
      Array.from({ length: count }, (_, turn) => [user(`msg_u${turn}`, `soru ${turn}`), ...Array.from({ length: steps }, (__, part) => said(`msg_a${turn}x${part}`, [step(1)])), said(`msg_z${turn}`, [text(`cevap ${turn}`)])]).flat();
    const readAll = async (hosts) => {
      const pages = [await readTranscript(hosts, 'msi', 'ses_1', drawn, undefined, { rich: true })];
      while (pages[0].older) pages.unshift(await readOlder(hosts, 'msi', 'ses_1', drawn, undefined, pages[0].older));
      return pages;
    };

    it.each([
      ['of steps stored apart', turns(500, 2)],
      ['of long turns', turns(60, 9)],
      ['of short words', turns(500, 0)],
      ['of large texts', Array.from({ length: 80 }, (_, n) => (n % 2 ? said(`msg_${n}`, [text('c'.repeat(100_000))]) : user(`msg_${n}`, 'soru')))],
    ])('gives every message of a session %s once and in order', async (_name, records) => {
      const pages = await readAll(machine(records));
      const all = pages.flatMap(({ messages }) => messages);
      const whole = toTranscript(records, drawn, undefined, { rich: true });
      expect(all.map(({ id }) => id)).toEqual(whole.map(({ id }) => id));
      expect(all).toEqual(whole);
      expect(pages.every(({ messages }) => messages.length <= 30)).toBe(true);
      expect(pages[0].hasOlder).toBe(false);
    });

    it('finds its place after new messages came', async () => {
      const records = turns(40, 0);
      const { messages, older } = await readTranscript(machine(records), 'msi', 'ses_1', drawn, undefined, { rich: true });
      const grown = machine([...records, ...Array.from({ length: 70 }, (_, n) => user(`msg_n${n}`, 'yeni'))]);
      const page = await readOlder(grown, 'msi', 'ses_1', drawn, undefined, older);
      expect(page.messages.at(-1).id).toBe('msg_z24');
      expect(messages[0].id).toBe('msg_u25');
    });

    it('says that a place is gone', async () => {
      const { older } = await readTranscript(machine(turns(40, 0)), 'msi', 'ses_1', drawn);
      await expect(readOlder(machine(turns(3, 0)), 'msi', 'ses_1', drawn, undefined, older)).rejects.toMatchObject({ isLost: true });
      for (const wrong of [undefined, 'x', Buffer.from('{"cursor":5}').toString('base64url'), Buffer.from('null').toString('base64url')]) {
        await expect(readOlder(machine([]), 'msi', 'ses_1', drawn, undefined, wrong)).rejects.toMatchObject({ isLost: true });
      }
    });
  });

  describe('for a client that draws its steps', () => {
    const words = { ...plain, files: (value) => [...value.matchAll(/!\[(\w+)\]\(([^)]+)\)/g)].map(([, name, file]) => ({ name, file })), step: (name) => (name === 'Hidden' ? null : `${name} çalışıyor`) };
    const call = (id, name = 'Bash', state = {}) => ({ type: 'tool', id, name, time: { created: 0, completed: 1000 }, state: { status: 'completed', input: {}, ...state } });
    const rich = (records, options) => toTranscript(records, words, 'claude', { rich: true, ...options });

    it('names every step, and counts only what it shows', () => {
      const [answer] = rich([said('msg_1', [call('t1'), call('t2', 'Hidden')]), said('msg_2', [call('t3'), text('Bitti.')])]);
      expect(answer.parts).toEqual([{ type: 'steps', count: 2, seconds: 2, steps: [expect.objectContaining({ id: 't1', messageId: 'msg_1' }), expect.objectContaining({ id: 't3', messageId: 'msg_2' })] }, text('Bitti.')]);
      expect(rich([said('msg_1', [call('t2', 'Hidden')])])).toEqual([]);
    });

    it('tells the pictures of both sides by their place, never by their path', () => {
      const files = [{ name: 'plan.pdf', mime: 'application/pdf' }, { name: 'a.png', mime: 'image/png', source: { uri: '/api/session/s/attachment/f' } }];
      const [prompt, answer] = rich([user('msg_1', 'Bak', { files }), said('msg_2', [text('Biri ![bir](/x/1.png)'), text('![iki](/x/2.png)')])]);
      expect(prompt).toMatchObject({ files: ['plan.pdf', 'a.png'], images: [{ n: 1, name: 'a.png' }] });
      expect(answer.parts.filter(({ type }) => type === 'image')).toEqual([{ type: 'image', name: 'bir', messageId: 'msg_2', n: 0 }, { type: 'image', name: 'iki', messageId: 'msg_2', n: 1 }]);
      expect(toTranscript([user('msg_1', 'Bak', { files })], plain)[0].images).toBeUndefined();
    });

    it('shows only so many changes in the chat itself', () => {
      const edits = Array.from({ length: 70 }, (_, index) => call(`t${index}`, 'Edit', { input: { file_path: '/a.js', old_string: 'a', new_string: 'b' } }));
      const { steps } = rich([said('msg_1', edits)])[0].parts[0];
      expect(steps[59].diffs[0].lines).toEqual(['-a', '+b']);
      expect(steps[60].diffs[0]).toMatchObject({ lines: [], count: 2, additions: 1 });
    });
  });

  it('holds back only what may be half of a key in a text that is still written', () => {
    const open = { time: { created: 2 } };
    expect(toTranscript([said('msg_1', [text('Önce'), step(1), text('sonra gho_ab')], open)], plain).at(-1).parts).toEqual([{ type: 'text', text: 'Önce' }, { type: 'steps', count: 1, seconds: 1 }, { type: 'text', text: 'sonra gho_' }]);
    expect(toTranscript([said('msg_1', [text('eyJ')], open)], plain)).toEqual([]);
  });

  it.each([
    ['Işık **söndü.**', 'Işık **söndü.**'],
    ['toplam 80', 'toplam 80'],
    ['bitti 🎉', 'bitti 🎉'],
    ['`npm test`', '`npm test`'],
    ['adres https://ali:giz', 'adres https:'],
    ['mysql -pgiz', 'mysql '],
    ['önce sk-ant', 'önce sk'],
    ['AIzaSy', ''],
    ['foo(AKIAGIZ', 'foo'],
    ['parola2x', 'parola'],
  ])('lets %j go as %j', (written, shown) => {
    expect(settledText(written)).toBe(shown);
  });

  it('says that a turn was stopped before its first word', () => {
    expect(toTranscript([user('msg_1', 'Dur')], plain, 'claude', { isStopped: true }).at(-1)).toMatchObject({ role: 'assistant', parts: [{ type: 'stopped' }] });
    expect(toTranscript([user('msg_1', 'Dur'), said('msg_2', [text('Tamam')])], plain, 'claude', { isStopped: true }).at(-1).parts).toEqual([text('Tamam')]);
  });
});

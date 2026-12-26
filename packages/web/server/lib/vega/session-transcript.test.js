import { describe, expect, it, vi } from 'vitest';

import { readTranscript, toTranscript } from './session-transcript.js';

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
});

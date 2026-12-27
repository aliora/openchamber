import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { NEW_CHAT_NAME, RESET_TEXT, createChats } from './chats.js';
import { createConversationLog } from './conversation-log.js';

const silent = { warn: () => {} };
const PAGE = '11111111-2222-4333-8444-555555555555';

const setup = (root = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-chats-'))) => {
  let time = new Date(2026, 11, 24, 9, 0, 0).getTime();
  const now = () => (time += 1000);
  const legacyDir = path.join(root, 'conversations');
  const dir = path.join(root, 'chats');
  const open = () => createChats({ dir, legacyDir, log: createConversationLog({ dir: legacyDir, now, logger: silent }), now, logger: silent });
  return { root, dir, legacyDir, open };
};

const say = (chats, id, text, fields = {}) => chats.log.write('line', { id, role: 'user', text, ...fields });
const answer = (chats, id, text, fields = {}) => chats.log.write('line', { id, role: 'vega', text, ...fields });
const texts = (chats, chatId) => chats.log.readHistory({ chatId }).lines.map(({ text }) => text);

const writeLegacy = ({ legacyDir }) => {
  fs.mkdirSync(path.join(legacyDir, 'pages'), { recursive: true });
  const day = (name, events) => fs.writeFileSync(path.join(legacyDir, `${name}.jsonl`), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  day('2026-12-22', [
    { at: '2026-12-22T08:00:00.000Z', conversationId: 'c1', type: 'conversation_start' },
    { at: '2026-12-22T08:00:01.000Z', conversationId: 'c1', type: 'line', id: 'l1', role: 'user', text: 'Pi5 nasıl?' },
    { at: '2026-12-22T08:00:02.000Z', conversationId: 'c1', type: 'line', id: 'l2', role: 'vega', text: 'Pi5 açık.', screen: 'yük 0.4' },
    { at: '2026-12-22T08:00:03.000Z', conversationId: 'c1', type: 'line', id: 'l3', role: 'user', text: 'yanlış' },
    { at: '2026-12-22T08:00:04.000Z', conversationId: 'c1', type: 'withdrawn', id: 'l3' },
    { at: '2026-12-22T08:05:00.000Z', conversationId: 'c1', type: 'summary', text: 'Pi5 konuşuldu.' },
  ]);
  day('2026-12-23', [
    { at: '2026-12-23T08:00:00.000Z', conversationId: 'c2', type: 'work', card: { id: 'w1', status: 'done', title: 'Disk', steps: [] } },
    { at: '2026-12-23T08:00:01.000Z', conversationId: 'c2', type: 'phone', card: { id: 'p1', state: 'done', title: 'Alarm' } },
    { at: '2026-12-23T08:00:02.000Z', conversationId: 'c2', type: 'line', id: 'l4', role: 'vega', text: '', page: { id: PAGE, title: 'Boş disk' } },
  ]);
  fs.appendFileSync(path.join(legacyDir, '2026-12-23.jsonl'), '{"yarım');
  fs.writeFileSync(path.join(legacyDir, 'pages', `${PAGE}.html`), '<p>disk</p>');
};

const snapshotOf = (dir) =>
  Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort().map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));

describe('chats: the history from before them', () => {
  it('becomes one chat with the same lines, cards, summary and pages, and the old files stay as they were', () => {
    const env = setup();
    writeLegacy(env);
    const before = snapshotOf(env.legacyDir);
    const old = createConversationLog({ dir: env.legacyDir, logger: silent }).readHistory();
    const chats = env.open();

    expect(chats.list()).toMatchObject([{ id: 'previous', name: 'Önceki konuşma', lastLine: 'Boş disk', empty: false, archived: false }]);
    expect(chats.log.readHistory()).toEqual(old);
    expect(texts(chats)).toEqual(['Pi5 nasıl?', 'Pi5 açık.', '']);
    expect(chats.log.readPage(PAGE)).toBe('<p>disk</p>');
    expect(snapshotOf(env.legacyDir)).toEqual(before);
  });

  it('makes no twin when it is opened again, nor when the index was not written the first time', () => {
    const env = setup();
    writeLegacy(env);
    const first = env.open().log.readHistory();
    expect(env.open().list()).toHaveLength(1);
    fs.rmSync(path.join(env.dir, 'index.json'));
    const chats = env.open();
    expect(chats.list()).toMatchObject([{ id: 'previous', name: 'Önceki konuşma' }]);
    expect(chats.log.readHistory()).toEqual(first);
  });

  it('is not needed: without one there is a single empty chat', () => {
    const chats = setup().open();
    expect(chats.list()).toMatchObject([{ name: NEW_CHAT_NAME, empty: true }]);
    expect(chats.context()).toBe('');
  });
});

describe('chats', () => {
  it('keeps each chat to its own lines and context, also after a restart', () => {
    const env = setup();
    let chats = env.open();
    const a = chats.activeId;
    say(chats, '1', 'kod adım Lale');
    chats.log.write('summary', { text: 'Lale konuşuldu' });
    const b = chats.create().id;
    expect(chats.context()).toBe('');
    say(chats, '2', 'saat kaç');
    answer(chats, '3', 'Lale için not', { chatId: a });

    chats = env.open();
    expect(chats.activeId).toBe(b);
    expect(texts(chats, b)).toEqual(['saat kaç']);
    expect(texts(chats, a)).toEqual(['kod adım Lale', 'Lale için not']);
    chats.open(a);
    expect(chats.context()).toContain('kod adım Lale');
    expect(chats.context()).toContain('Lale konuşuldu');
    expect(chats.context()).not.toContain('saat kaç');
  });

  it('does not add a second empty chat', () => {
    const chats = setup().open();
    const first = chats.activeId;
    expect(chats.create().id).toBe(first);
    say(chats, '1', 'merhaba');
    const second = chats.create().id;
    expect(second).not.toBe(first);
    chats.open(first);
    expect(chats.create().id).toBe(second);
    expect(chats.list()).toHaveLength(2);
  });

  it('gives the brain nothing from above a reset, and keeps the text', () => {
    const env = setup();
    let chats = env.open();
    chats.reset();
    expect(texts(chats)).toEqual([]);
    say(chats, '1', 'kod adım Lale');
    chats.log.write('summary', { text: 'Lale konuşuldu' });
    chats.setBrain(chats.activeId, { hostId: 'local', sessionId: 'ses_a' });
    chats.reset();
    chats.reset();
    chats = env.open();
    expect(texts(chats)).toEqual(['kod adım Lale', RESET_TEXT]);
    expect(chats.context()).toBe('');
    expect(chats.get(chats.activeId)).toMatchObject({ brain: null, lastLine: 'kod adım Lale' });
    expect(chats.chatOf('local', 'ses_a')).toEqual({ chatId: chats.activeId, current: false });
    say(chats, '2', 'devam');
    expect(chats.context()).toContain('devam');
    expect(chats.context()).not.toContain('Lale');
    for (let i = 0; i < 250; i += 1) answer(chats, `v${i}`, `satır ${i}`);
    expect(chats.context()).not.toContain('Lale');
  });

  it('names a chat after its first request and takes that back with the line', () => {
    const chats = setup().open();
    answer(chats, '0', 'Buradayım.');
    say(chats, '1', 'yanlış duyulan');
    expect(chats.list()[0]).toMatchObject({ name: 'yanlış duyulan', empty: false });
    chats.log.write('withdrawn', { id: '1' });
    expect(chats.list()[0]).toMatchObject({ name: NEW_CHAT_NAME, empty: true, lastLine: 'Buradayım.' });
    say(chats, '2', 'pixel sunucusundaki günlüklere bakıp dünden beri olan hataları özetle');
    expect(chats.list()[0].name.length).toBeLessThanOrEqual(40);
    expect(chats.list()[0].name).toMatch(/^pixel sunucusundaki günlüklere.*…$/);
  });

  it('never changes a name the owner gave', () => {
    const env = setup();
    let chats = env.open();
    const id = chats.activeId;
    expect(chats.rename(id, '  Kira   işleri ')).toBe(true);
    expect(chats.rename(id, '   ')).toBe(false);
    expect(chats.rename('yok', 'x')).toBe(false);
    say(chats, '1', 'kirayı yatır');
    chats.log.write('withdrawn', { id: '1' });
    expect(chats.get(id).name).toBe('Kira işleri');
    fs.writeFileSync(path.join(env.dir, 'index.json'), '{bozuk');
    chats = env.open();
    expect(chats.get(id).name).toBe('Kira işleri');
    expect(fs.readdirSync(env.dir).some((name) => name.startsWith('index.json.broken-'))).toBe(true);
  });

  it('lists the most recently used first and moves on when the active one is archived', () => {
    const chats = setup().open();
    const a = chats.activeId;
    say(chats, '1', 'a');
    const b = chats.create().id;
    say(chats, '2', 'b');
    expect(chats.list().map(({ id }) => id)).toEqual([b, a]);
    answer(chats, '3', 'bitti', { chatId: a });
    expect(chats.list().map(({ id }) => id)).toEqual([a, b]);
    chats.archive(b, true);
    expect(chats.activeId).toBe(a);
    chats.archive(a, true);
    expect(chats.list().filter(({ archived }) => !archived)).toMatchObject([{ id: chats.activeId, empty: true }]);
    expect(chats.open(a)).toMatchObject({ archived: false });
    expect(chats.open('yok')).toBeNull();
  });

  it('erases a line in every chat, also from the name it gave', () => {
    const place = setup();
    const chats = place.open();
    say(chats, 'said-1', 'Sütlaç tarifi', { napping: true });
    say(chats, 'u1', 'Diske bak');
    chats.log.erase(['said-1']);
    expect(texts(chats, chats.activeId)).toEqual(['Diske bak']);
    const files = fs.readdirSync(place.dir).filter((name) => fs.statSync(path.join(place.dir, name)).isFile());
    expect(files.map((name) => fs.readFileSync(path.join(place.dir, name), 'utf8')).join()).not.toContain('Sütlaç');
  });

  it('masks secrets in the file and in the index, and keeps both to the owner', () => {
    const env = setup();
    const chats = env.open();
    say(chats, '1', 'token=abcdef123456 ile dene');
    for (const name of ['index.json', `${chats.activeId}.jsonl`]) {
      const file = path.join(env.dir, name);
      expect(fs.readFileSync(file, 'utf8')).not.toContain('abcdef123456');
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('clears to one empty chat and does not bring the old history back', () => {
    const env = setup();
    writeLegacy(env);
    env.open().log.clear();
    const chats = env.open();
    expect(chats.list()).toMatchObject([{ empty: true }]);
    expect(chats.log.readPage(PAGE)).toBeNull();
  });
});

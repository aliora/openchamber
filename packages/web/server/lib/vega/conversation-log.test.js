import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { createConversationLog, maskSecrets } from './conversation-log.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOON = new Date(2026, 11, 20, 12, 0, 0).getTime();

const tempDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vega-log-')), 'conversations');
const readLines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));

describe('createConversationLog', () => {
  it('writes one owner-only JSON line per event into the day file, tagged with the conversation', () => {
    const dir = tempDir();
    const log = createConversationLog({ dir, now: () => NOON });
    log.start();
    log.write('user', { text: 'Pi5 nasıl?' });
    log.end();
    log.write('user', { text: 'sonra' });

    const file = path.join(dir, '2026-12-20.jsonl');
    const lines = readLines(file);
    expect(lines.map((line) => line.type)).toEqual(['conversation_start', 'user', 'conversation_end', 'user']);
    expect(lines[1].conversationId).toBe(lines[0].conversationId);
    expect(lines[3].conversationId).toBeNull();
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it('gives back each phone card as it last was', () => {
    const log = createConversationLog({ dir: tempDir(), now: () => NOON });
    for (const [id, state] of [['a', 'done'], ['b', 'done'], ['a', 'undone']]) log.write('phone', { card: { id, state } });
    expect(log.readHistory().phone).toEqual([{ id: 'b', state: 'done' }, { id: 'a', state: 'undone' }]);
  });

  it('gives back each work card as it last was, without the ones taken back', () => {
    const log = createConversationLog({ dir: tempDir(), now: () => NOON });
    const save = (id, status) => log.write('work', { card: { id, status, title: id, steps: [] } });
    save('a', 'running');
    save('b', 'running');
    save('c', 'running');
    save('a', 'done');
    save('b', 'withdrawn');
    expect(log.readHistory().work).toMatchObject([{ id: 'c', status: 'running' }, { id: 'a', status: 'done' }]);
  });

  it('starts a conversation once until it ends', () => {
    const log = createConversationLog({ dir: tempDir(), now: () => NOON });
    log.start();
    const first = log.conversationId;
    log.start();
    expect(log.conversationId).toBe(first);
  });

  it('deletes day files older than two weeks', () => {
    const dir = tempDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '2026-12-01.jsonl'), '{}\n');
    fs.writeFileSync(path.join(dir, '2026-12-10.jsonl'), '{}\n');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'kept');
    createConversationLog({ dir, now: () => NOON }).write('user', { text: 'x' });
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-10.jsonl', '2026-12-20.jsonl', 'notes.txt']);
  });

  it('deletes the oldest files while all of them pass the size limit, never today’s', () => {
    const dir = tempDir();
    fs.mkdirSync(dir, { recursive: true });
    for (const day of ['2026-12-17', '2026-12-18', '2026-12-19']) fs.writeFileSync(path.join(dir, `${day}.jsonl`), 'x'.repeat(400));
    let now = NOON - DAY_MS;
    const log = createConversationLog({ dir, now: () => now, maxTotalBytes: 1000 });
    log.write('user', { text: 'dün' });
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-18.jsonl', '2026-12-19.jsonl']);
    now = NOON;
    log.write('user', { text: 'bugün' });
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-18.jsonl', '2026-12-19.jsonl', '2026-12-20.jsonl']);
  });

  it('masks secrets before writing', () => {
    const dir = tempDir();
    const log = createConversationLog({ dir, now: () => NOON });
    log.write('tool_call', { args: { request: 'curl -H "Authorization: Bearer abc123" https://x?token=s3cr3t&key=k1 password=hunter2' } });
    const text = fs.readFileSync(path.join(dir, '2026-12-20.jsonl'), 'utf8');
    for (const secret of ['abc123', 's3cr3t', 'k1', 'hunter2']) expect(text).not.toContain(secret);
  });
});

// Fake credentials in the shapes real ones have, built at run time so no scanner mistakes them for real keys.
const FAKE = {
  google: `AIza${'x'.repeat(35)}`,
  openai: `sk-${'a1'.repeat(12)}`,
  github: `ghp_${'b2'.repeat(15)}`,
  githubPat: `github_pat_${'c3'.repeat(15)}`,
  slack: `xoxb-${'1'.repeat(12)}-${'d'.repeat(8)}`,
  jwt: `eyJ${'h'.repeat(10)}.eyJ${'p'.repeat(10)}.${'s'.repeat(12)}`,
  aws: `AKIA${'Q'.repeat(16)}`,
};

describe('maskSecrets', () => {
  it('keeps the label and hides the value', () => {
    expect(maskSecrets('api_key=XYZ next')).toBe('api_key=*** next');
    expect(maskSecrets('Bearer tok.en')).toBe('Bearer ***');
    expect(maskSecrets('nothing secret here')).toBe('nothing secret here');
  });

  it.each(Object.entries(FAKE))('hides a %s key by its shape anywhere in the text', (_name, secret) => {
    expect(maskSecrets(`şunu kullan ${secret} tamam`)).toBe('şunu kullan *** tamam');
  });

  it.each([
    ['apikey=abc123', 'apikey=***'],
    ['API-KEY: abc123', 'API-KEY: ***'],
    ['passwd=hunter2', 'passwd=***'],
    ['pwd: hunter2', 'pwd: ***'],
    ['{"password":"hunter2"}', '{"password":"***"}'],
    ["{'api_key': 'abc123'}", "{'api_key': '***'}"],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic ***'],
    ['psql --password hunter2 db', 'psql --password *** db'],
    ['gh auth --token=abc123', 'gh auth --token=***'],
    ['mysql -uroot -phunter2 shop', 'mysql -uroot -p*** shop'],
  ])('hides a named value: %s', (text, expected) => {
    expect(maskSecrets(text)).toBe(expected);
  });

  it('leaves look-alikes that carry no secret', () => {
    expect(maskSecrets('ssh -p 22 pi5')).toBe('ssh -p 22 pi5');
    expect(maskSecrets('sk-short')).toBe('sk-short');
  });
});

describe('createConversationLog masking', () => {
  it('masks every string in an event, nested tool arguments included, and hides fields named like secrets', () => {
    const dir = tempDir();
    const log = createConversationLog({ dir, now: () => NOON });
    log.write('tool_call', { name: 'delegate', args: { request: `Pi5'te ${FAKE.google} ile dene`, password: 'hunter2', nested: [{ token: 'abc' }, `--token ${FAKE.github}`] } });
    log.write('user', { text: 'şifrem mysql -phunter2' });
    const text = fs.readFileSync(path.join(dir, '2026-12-20.jsonl'), 'utf8');
    for (const secret of [FAKE.google, FAKE.github, 'hunter2', '"abc"']) expect(text).not.toContain(secret);
    const [toolCall] = readLines(path.join(dir, '2026-12-20.jsonl'));
    expect(toolCall.args).toEqual({ request: "Pi5'te *** ile dene", password: '***', nested: [{ token: '***' }, '--token ***'] });
  });

  it('reads the newest shown lines oldest first and the newest summary, both masked, across day files', () => {
    const dir = tempDir();
    let now = NOON - DAY_MS;
    const log = createConversationLog({ dir, now: () => now });
    log.write('line', { id: 'a', role: 'user', text: 'dünkü soru' });
    log.write('summary', { text: 'eski özet' });
    log.write('user', { text: 'G8 olayı, satır değil' });
    now = NOON;
    log.write('line', { id: 'b', role: 'vega', text: 'anahtar token=abc123secret', source: 'gemini', flags: [] });
    log.write('summary', { text: 'yeni özet' });
    log.write('line', { id: 'c', role: 'user', text: 'son', spoken: true });

    const history = log.readHistory();
    expect(history.lines.map((line) => [line.id, line.text])).toEqual([
      ['a', 'dünkü soru'],
      ['b', 'anahtar token=***'],
      ['c', 'son'],
    ]);
    expect(history.lines[2].spoken).toBe(true);
    expect(history.summary.text).toBe('yeni özet');
    expect(log.readHistory({ maxLines: 2 }).lines.map((line) => line.id)).toEqual(['b', 'c']);
  });

  it('reads an empty history when nothing was logged and skips a torn line', () => {
    const dir = tempDir();
    expect(createConversationLog({ dir }).readHistory()).toEqual({ lines: [], summary: null, work: [], phone: [] });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '2026-12-20.jsonl'), '{"type":"line","id":"x","role":"user","text":"tam"}\n{"type":"li');
    expect(createConversationLog({ dir, now: () => NOON }).readHistory().lines.map((line) => line.id)).toEqual(['x']);
  });

  it('reads only the tail of a large day file', () => {
    const dir = tempDir();
    const log = createConversationLog({ dir, now: () => NOON });
    log.write('line', { id: 'first', role: 'user', text: 'en eski' });
    log.write('user', { text: 'x'.repeat(2 * 1024 * 1024) });
    log.write('line', { id: 'last', role: 'user', text: 'en yeni' });
    expect(log.readHistory().lines.map((line) => line.id)).toEqual(['last']);
  });

  it('leaves out a line that was withdrawn later', () => {
    const log = createConversationLog({ dir: tempDir(), now: () => NOON });
    log.write('line', { id: 'a', role: 'user', text: 'Bana bir' });
    log.write('withdrawn', { id: 'a' });
    log.write('line', { id: 'b', role: 'user', text: 'Bana bir masal anlat' });
    expect(log.readHistory().lines.map((line) => line.id)).toEqual(['b']);
  });

  it('erases lines from the files, and lets nap lines push no others out', () => {
    const dir = tempDir();
    const log = createConversationLog({ dir, now: () => NOON });
    log.write('line', { id: 'a', role: 'user', text: 'Merhaba' });
    for (let i = 0; i < 250; i += 1) log.write('line', { id: `said-${i}`, role: 'user', text: `not ${i}`, napping: true });
    expect(log.readHistory().lines).toHaveLength(251);
    log.erase(Array.from({ length: 250 }, (_, i) => `said-${i}`));
    expect(log.readHistory().lines.map((line) => line.id)).toEqual(['a']);
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join()).not.toContain('not ');
  });

  it('clears every day file and keeps logging afterwards', () => {
    const dir = tempDir();
    const log = createConversationLog({ dir, now: () => NOON });
    log.write('line', { id: 'a', role: 'user', text: 'silinecek' });
    log.write('summary', { text: 'silinecek özet' });
    fs.writeFileSync(path.join(dir, '2026-12-19.jsonl'), '{"type":"line","id":"old","role":"user","text":"dün"}\n');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'kept');

    log.clear();

    expect(fs.readdirSync(dir)).toEqual(['notes.txt']);
    expect(log.readHistory()).toEqual({ lines: [], summary: null, work: [], phone: [] });
    log.write('line', { id: 'b', role: 'user', text: 'yeni' });
    expect(log.readHistory().lines.map((line) => line.id)).toEqual(['b']);
    expect(fs.statSync(path.join(dir, '2026-12-20.jsonl')).mode & 0o777).toBe(0o600);
  });

  it('keeps pages in files only the owner reads and deletes them with the history or after two weeks', () => {
    const dir = tempDir();
    let time = Date.now();
    const log = createConversationLog({ dir, now: () => time });
    const id = log.writePage('<p>Şema</p>');
    expect(log.readPage(id)).toBe('<p>Şema</p>');
    expect(fs.statSync(path.join(dir, 'pages', `${id}.html`)).mode & 0o777).toBe(0o600);
    expect(log.readPage('../../secret')).toBeNull();
    expect(log.readPage('00000000-0000-0000-0000-000000000000')).toBeNull();

    time += 15 * 24 * 60 * 60 * 1000;
    log.write('line', { id: 'a', role: 'user', text: 'iki hafta sonra' });
    expect(log.readPage(id)).toBeNull();

    const next = log.writePage('<p>yeni</p>');
    log.clear();
    expect(log.readPage(next)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';

import { stepText } from './activity.js';
import { maskSecrets } from './secret-mask.js';
import { pageOf, stepDetail, stepRow } from './session-steps.js';

const describeStep = { step: (name, input) => stepText(name, input, []), prompt: maskSecrets };
const call = (name, input, state = {}) => ({ type: 'tool', id: 'c1', name, state: { status: 'completed', input, ...state }, time: { created: 1000, completed: 4000 } });
const printed = (text) => ({ content: [{ type: 'text', text }] });
const row = (item) => stepRow(item, 'msg_1', describeStep);
const KEY = `sk-${'a1B2'.repeat(8)}`;

describe('a step of a session', () => {
  it('is one plain line that says there is output without carrying it', () => {
    const step = row(call('Bash', { command: 'git status' }, printed('x'.repeat(1024 * 1024))));
    expect(step).toEqual({ id: 'c1', messageId: 'msg_1', kind: 'command', text: 'Değişikliklere bakıyor', status: 'done', seconds: 3, hasOutput: true });
    expect(row(call('ToolSearch', {}))).toBeNull();
    expect(row(call('Read', { file_path: '/a/b.js' }, { status: 'running' }))).toMatchObject({ status: 'running', text: 'b.js dosyasını okuyor' });
    expect(row(call('Read', {}, { status: 'streaming', input: '' })).status).toBe('running');
    expect(row(call('Bash', { command: 'ls' }, { status: 'error', error: { message: 'yok' } })).status).toBe('error');
  });

  it('shows what an edit changed, from its patch or from the words it was given', () => {
    const patch = 'diff --git a/x.js b/x.js\n--- a/x.js\n+++ b/x.js\n@@ -1,3 +1,3 @@\n bir\n-iki\n+üç\n dört\n@@ -9 +9 @@\n--- eski\n+yeni\n\\ No newline at end of file\n';
    expect(row(call('apply_patch', {}, { metadata: { files: [{ file: 'src/x.js', patch }] } })).diffs).toEqual([
      { file: 'x.js', additions: 2, deletions: 2, lines: [' bir', '-iki', '+üç', ' dört', '', '--- eski', '+yeni'], count: 7 },
    ]);
    const edit = call('Edit', { file_path: '/a/x.js', old_string: 'bir\niki\nüç', new_string: 'bir\n2\nüç' });
    expect(row(edit).diffs).toEqual([{ file: 'x.js', additions: 1, deletions: 1, lines: [' bir', '-iki', '+2', ' üç'], count: 4 }]);
    const long = row(call('Write', { file_path: '/a/y.js', content: 'satır\n'.repeat(40) })).diffs[0];
    expect(long).toMatchObject({ additions: 40, deletions: 0, count: 40 });
    expect(long.lines).toHaveLength(12);
    expect(row({ ...edit, state: { ...edit.state, status: 'error', error: { message: 'x' } } }).diffs).toBeUndefined();
  });

  it('hides a key in a change, in a command and in what it printed, also where two pages meet', () => {
    const edit = call('Edit', { file_path: '/a/.env', old_string: 'A=1', new_string: `API_KEY=${KEY}\nB=2` });
    expect(row(edit).diffs[0].lines).toEqual(['-A=1', '+API_KEY=***', '+B=2']);
    const output = `${'.'.repeat(63 * 1024 - 4)} ${KEY} son${'.'.repeat(500)}`;
    const item = call('Bash', { command: `curl -H "Authorization: Bearer ${KEY}" x` }, printed(output));
    const first = stepDetail(item, { part: 'output' }, maskSecrets);
    const second = stepDetail(item, { part: 'output', from: first.next }, maskSecrets);
    expect(first.command).not.toContain(KEY);
    expect(first.text + second.text).toBe(`${'.'.repeat(63 * 1024 - 4)} *** son${'.'.repeat(500)}`);
    const coloured = `sk-${'a'.repeat(12)}\u001b[31m${'b'.repeat(12)}\u001b[0m`;
    expect(stepDetail(call('Bash', { command: 'x' }, printed(coloured)), { part: 'output' }, maskSecrets).text).toBe('***');
  });

  it('names the session it opened', () => {
    expect(row(call('subagent', { description: 'Ara' }, { metadata: { sessionID: 'ses_c' } })).child).toBe('ses_c');
    const opened = call('mcp__openchamber__openchamber', { action: 'session.create', parameters: {} }, printed('{\n  "sessionId": "ses_d"\n}'));
    expect(row(opened).child).toBe('ses_d');
    expect(row({ ...opened, state: { ...opened.state, input: { action: 'session.list' } } }).child).toBeUndefined();
  });
});

describe('a page of output', () => {
  it.each([
    ['lines', `${'satır 😀 "tırnak"\n'.repeat(60000)}`],
    ['one line', '😀ğ'.repeat(200000)],
    ['escapes', '\u0001\\'.repeat(100000)],
  ])('of %s is at most 64 KB on the line, and the pages join to the whole', (_, text) => {
    let from = 0;
    let whole = '';
    while (from !== null) {
      const page = pageOf(text, from);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(64 * 1024);
      expect(page.text.isWellFormed()).toBe(true);
      whole += page.text;
      from = page.next;
    }
    expect(whole === text).toBe(true);
  });

  it('takes no place outside the text', () => {
    for (const from of [-5, 1.5, 'x', undefined]) expect(pageOf('abc', from)).toEqual({ text: 'abc', next: null });
    expect(pageOf('abc', 99)).toEqual({ text: '', next: null });
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { guardRule } from '../engine/guard.js';
import { createTodayApprovals, todayScope } from './today-approvals.js';

const scopeOf = (tool, input, host = 'local') => todayScope({ host, tool, rule: guardRule(tool, input), input });
const mail = (to, more = {}) => scopeOf('mcp__claude_ai_Gmail__send_message', { to, subject: 'Merhaba', body: 'Selam', ...more });

describe('what "today" covers', () => {
  it('names the people however they are written', () => {
    expect(mail('Ayşe <A@Example.com>, b@example.com').recipients).toEqual(['a@example.com', 'b@example.com']);
    expect(mail(['b@example.com', 'a@example.com'])).toEqual(mail('a@example.com,b@example.com'));
    expect(scopeOf('mcp__sms__send_sms', { to: '+90 555 000 00 00' }).recipients).toEqual(['+905550000000']);
    expect(scopeOf('mcp__cal__create_event', { title: 'Toplantı', attendees: [{ email: 'a@example.com' }] }).recipients).toEqual(['a@example.com']);
  });

  it('keeps accounts apart', () => {
    expect(mail('a@example.com', { from: 'x@example.com' })).not.toEqual(mail('a@example.com', { from: 'y@example.com' }));
    expect(mail('a@example.com')).not.toEqual(scopeOf('mcp__claude_ai_Gmail_2__send_message', { to: 'a@example.com', subject: 'Merhaba', body: 'Selam' }));
  });

  it('counts a hidden copy as one more person', () => {
    expect(mail('a@example.com', { bcc: 'c@example.com' }).recipients).toEqual(['a@example.com', 'c@example.com']);
  });

  it('covers a move to the trash', () => {
    expect(scopeOf('mcp__mail__trash_thread', { thread_id: 't1' })).toEqual(scopeOf('mcp__mail__trash_thread', { thread_id: 't2' }));
  });

  it.each([
    ['a payment', 'mcp__food__place_order', { restaurant: 'Deneme' }],
    ['a delete', 'mcp__mail__delete_thread', { thread_id: 't1' }],
    ['a delete of a calendar event', 'mcp__cal__delete_event', { event_id: 'e1' }],
    ['a trash call that deletes for good', 'mcp__mail__trash_thread', { thread_id: 't1', permanent: true }],
    ['emptying the trash', 'mcp__mail__empty_trash', {}],
    ['a lock', 'mcp__home__unlock_door', { to: 'a@example.com' }],
    ['a bulk change', 'mcp__mail__trash_threads', { ids: ['1', '2', '3'] }],
    ['a reply, which does not name whom it reaches', 'mcp__mail__reply', { message_id: 'm1', body: 'Tamam' }],
    ['a reply to all', 'mcp__mail__send_message', { to: 'a@example.com', reply_all: true }],
    ['a recipient given by name', 'mcp__chat__send_message', { to: 'herkes' }],
    ['a recipient in an unknown field', 'mcp__mail__send_message', { to: 'a@example.com', copy: 'c@example.com' }],
    ['a change to an event others were invited to', 'mcp__cal__update_event', { event_id: 'e1', attendees: ['a@example.com'] }],
    ['a public share', 'mcp__drive__share_file', { file_id: 'f1', type: 'anyone' }],
    ['a service call that hides its effect', 'mcp__home__call_service', { service: 'x' }],
  ])('leaves out %s', (_what, tool, input) => {
    expect(guardRule(tool, input)).not.toBeNull();
    expect(scopeOf(tool, input)).toBeNull();
  });
});

describe('the saved approvals', () => {
  const by = { platform: 'ios', method: 'faceid' };
  let dir;
  let time;
  const open = () => createTodayApprovals({ file: path.join(dir, 'vega', 'today.json'), now: () => time });
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-today-'));
    time = Date.parse('2026-05-10T12:00:00+03:00');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('outlive a restart and end at midnight in Turkey', () => {
    open().add(mail('a@example.com'), by);
    expect(fs.statSync(path.join(dir, 'vega', 'today.json')).mode & 0o777).toBe(0o600);
    time = Date.parse('2026-05-10T23:59:59+03:00');
    expect(open().covers(mail('a@example.com'))).toBe(true);
    time = Date.parse('2026-05-11T00:00:00+03:00');
    expect(open().covers(mail('a@example.com'))).toBe(false);
  });

  it('cover only the same people, the same account and the same machine', () => {
    const approvals = open();
    approvals.add(mail('a@example.com'), by);
    expect(approvals.covers(mail('a@example.com', { subject: 'Başka konu' }))).toBe(true);
    expect(approvals.covers(mail('b@example.com'))).toBe(false);
    expect(approvals.covers(mail('a@example.com, b@example.com'))).toBe(false);
    expect(approvals.covers(scopeOf('mcp__claude_ai_Gmail__send_message', { to: 'a@example.com' }, 'other'))).toBe(false);
    expect(approvals.covers(null)).toBe(false);
  });

  it('drop the days that are over when a new one is saved', () => {
    open().add(mail('a@example.com'), by);
    time += 24 * 60 * 60 * 1000;
    open().add(mail('b@example.com'), by);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'vega', 'today.json'), 'utf8')).approvals).toHaveLength(1);
  });

  it('ask again when the file cannot be read', () => {
    fs.mkdirSync(path.join(dir, 'vega'));
    fs.writeFileSync(path.join(dir, 'vega', 'today.json'), '{');
    const approvals = createTodayApprovals({ file: path.join(dir, 'vega', 'today.json'), logger: { warn() {} } });
    expect(approvals.covers(mail('a@example.com'))).toBe(false);
  });
});

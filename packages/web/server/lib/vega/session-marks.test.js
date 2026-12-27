import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

import { createSessionMarks } from './session-marks.js';

const setup = (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vega-marks-'))) => {
  const clock = { at: 1000 };
  const file = path.join(dir, 'session-marks.json');
  return { clock, file, dir, marks: createSessionMarks({ file, now: () => clock.at, logger: { warn() {} } }) };
};

it('calls a session unread when its turn ended after the owner last saw it', () => {
  const { marks, clock } = setup();
  expect(marks.isUnread('mac', 'a', 900)).toBe(false);
  expect(marks.isUnread('mac', 'a', 1100)).toBe(true);
  clock.at = 1200;
  marks.view('mac', 'a');
  expect(marks.isUnread('mac', 'a', 1100)).toBe(false);
  expect(marks.isUnread('mac', 'a', 1300)).toBe(true);
  expect(marks.isUnread('garden', 'a', 1100)).toBe(true);
});

it('keeps a session the owner marked unread that way over a restart, until it is opened', () => {
  const { marks, dir } = setup();
  marks.markUnread('mac', 'a');
  const later = setup(dir);
  expect(later.marks.isUnread('mac', 'a')).toBe(true);
  expect(later.marks.isUnread('mac', 'b', 900)).toBe(false);
  later.marks.view('mac', 'a');
  expect(later.marks.isUnread('mac', 'a')).toBe(false);
});

it('forgets the oldest views without turning them unread again', () => {
  const { marks, clock, file } = setup();
  for (let index = 0; index < 1010; index += 1) {
    clock.at = 2000 + index;
    marks.view('mac', `s${index}`);
  }
  expect(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).viewed)).toHaveLength(1000);
  expect(marks.isUnread('mac', 's0', 1999)).toBe(false);
  expect(marks.isUnread('mac', 'new', 5000)).toBe(true);
});

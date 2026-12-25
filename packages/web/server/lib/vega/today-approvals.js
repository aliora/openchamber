import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { RECIPIENT_KEY, fieldsOf, tokensOf, verbOf } from '../engine/guard.js';

const OWNER_TIME_ZONE = 'Europe/Istanbul';
// `en-CA` writes a date as 2026-01-31.
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: OWNER_TIME_ZONE });

const scopeSchema = z.object({
  host: z.string().min(1),
  tool: z.string().min(1),
  rule: z.string().min(1),
  recipients: z.array(z.string()),
  terms: z.array(z.string()),
});
const approvalSchema = scopeSchema.extend({
  day: z.string(),
  createdAt: z.number(),
  platform: z.string(),
  method: z.enum(['faceid', 'button']),
});
const fileSchema = z.object({ approvals: z.array(z.unknown()) });

const TO_PEOPLE = new Set(['send-outside', 'event-invite', 'share-publish']);
// Another account behind the same connector, or another right on a shared file, is another kind of action.
const TERM_KEY = /^(from|sender|account|mailbox|profile|calendar|user_?(id|google_email|email)|account_?(id|email)|calendar_?id|role|permissions?|access|visibility)$/i;
const REPLY_ALL_KEY = /reply_?(to_?)?all/i;
const FOR_GOOD_KEY = /permanent|for_?ever|force|skip_?trash|purge/i;
const ADDRESS = /^[^\s@<>]+@[^\s@<>]+$/;
const PHONE = /^\+?[\d\s().-]{7,}$/;

const isSet = (value) => value !== undefined && value !== null && value !== '' && value !== false && !/^(false|0|no)$/i.test(String(value));

/** The addresses and numbers in a recipient field, or null when one of its values names nobody for certain. */
const peopleIn = (value) => {
  if (value === undefined || value === null || value === '') return [];
  if (Array.isArray(value)) {
    const lists = value.map(peopleIn);
    return lists.includes(null) ? null : lists.flat();
  }
  if (value instanceof Object) return peopleIn(value.email ?? value.emailAddress ?? value.address ?? value.phone ?? value.number ?? '?');
  const people = String(value).split(/[,;\n]/).map((part) => (/<([^<>]+)>/.exec(part)?.[1] ?? part).trim().toLowerCase()).filter(Boolean);
  if (people.every((person) => ADDRESS.test(person))) return people;
  return people.every((person) => PHONE.test(person)) ? people.map((person) => person.replace(/[\s().-]/g, '')) : null;
};

const sortedUnique = (values) => [...new Set(values)].sort();

/** Everyone the call names, or null when it reaches people it does not name. */
const recipientsOf = (tokens, fields) => {
  if (tokens.includes('reply') || fields.some(([key, value]) => REPLY_ALL_KEY.test(key) && isSet(value))) return null;
  const named = fields.filter(([key]) => RECIPIENT_KEY.test(key)).map(([, value]) => peopleIn(value));
  if (named.length === 0 || named.includes(null)) return null;
  const recipients = sortedUnique(named.flat());
  // An address in a field this module does not know may be one more recipient.
  const elsewhere = fields.some(([key, value]) => !TERM_KEY.test(key) && ADDRESS.test(String(value).trim()) && !recipients.includes(String(value).trim().toLowerCase()));
  return recipients.length > 0 && !elsewhere ? recipients : null;
};

/**
 * What "do not ask again today" covers for this call: the same connector tool of the same account, by the same rule,
 * and to exactly the same people. Null when the call is asked every time: a payment, a delete that cannot be undone, a
 * lock, a bulk change, and a call that does not show whom it reaches.
 */
export const todayScope = ({ host, tool, rule, input }) => {
  const tokens = tokensOf(tool);
  const fields = fieldsOf(input);
  const terms = sortedUnique(fields.filter(([key, value]) => TERM_KEY.test(key) && isSet(value)).map(([key, value]) => `${key}=${JSON.stringify(value)}`.toLowerCase()));
  const scope = { host, tool, rule, terms, recipients: [] };
  if (rule === 'tool-delete') {
    const recoverable = verbOf(tokens) === 'trash' && !tokens.includes('and') && !tokens.includes('empty');
    return recoverable && !fields.some(([key, value]) => FOR_GOOD_KEY.test(key) && isSet(value)) ? scope : null;
  }
  if (!TO_PEOPLE.has(rule)) return null;
  // A change to an event reaches everyone already invited, and the call does not name them.
  if (rule === 'event-invite' && !['create', 'add', 'schedule'].includes(verbOf(tokens))) return null;
  const recipients = recipientsOf(tokens, fields);
  return recipients && { ...scope, recipients };
};

const same = (one, other) => JSON.stringify(scopeSchema.parse(one)) === JSON.stringify(scopeSchema.parse(other));

const readApprovals = (file, logger) => {
  try {
    return fileSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))).approvals.flatMap((entry) => approvalSchema.safeParse(entry).data ?? []);
  } catch (error) {
    if (error.code !== 'ENOENT') logger.warn('[vega] today-approvals.json ignored:', error.message);
    return [];
  }
};

/**
 * The owner's "do not ask again today" answers (`vega/today-approvals.json`). They outlive a restart and end at
 * midnight in Turkey, wherever the server runs.
 */
export function createTodayApprovals({ file, now = Date.now, logger = console }) {
  let approvals = readApprovals(file, logger);
  const today = () => dayFormat.format(now());

  return {
    covers: (scope) => scope !== null && approvals.some((approval) => approval.day === today() && same(approval, scope)),
    add(scope, { platform, method }) {
      const day = today();
      const kept = approvals.filter((approval) => approval.day === day && !same(approval, scope));
      const next = [...kept, { ...scopeSchema.parse(scope), day, createdAt: now(), platform, method }];
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify({ approvals: next }, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temp, file);
      approvals = next;
    },
  };
}

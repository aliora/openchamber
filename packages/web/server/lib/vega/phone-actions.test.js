import { describe, expect, it } from 'vitest';

import { PHONE_ACTION_DEFINITIONS, PHONE_PARAMETER_PROPERTIES, PHONE_TOOL_DESCRIPTION, phoneAction, readPhoneInput } from './phone-actions.js';

const read = (action, input) => readPhoneInput(phoneAction(action), { action, ...input });

describe('phone actions', () => {
  it('names only inputs the schema has', () => {
    for (const { needs, anyOf } of PHONE_ACTION_DEFINITIONS) {
      for (const name of [...needs, ...anyOf]) expect(PHONE_PARAMETER_PROPERTIES).toHaveProperty(name);
    }
  });

  it('stays small in the context of the brain', () => {
    expect(PHONE_TOOL_DESCRIPTION.length).toBeLessThanOrEqual(2048);
    const schema = JSON.stringify([PHONE_ACTION_DEFINITIONS.map(({ action, description }) => ({ action, description })), PHONE_PARAMETER_PROPERTIES]);
    expect(schema.length).toBeLessThan(9000);
  });

  it('always asks before it deletes', () => {
    const asking = PHONE_ACTION_DEFINITIONS.filter(({ asks }) => asks === 'always').map(({ action }) => action);
    expect(asking).toEqual(['calendar.delete', 'reminders.delete']);
  });

  it('never runs a change without a rule about asking', () => {
    for (const { kind, asks } of PHONE_ACTION_DEFINITIONS) if (kind !== 'read') expect(asks).not.toBe('never');
  });

  it('keeps the phone and the wish apart from what is sent to the phone', () => {
    expect(read('calendar.add', { title: 'Diş', start: '2026-01-31T11:00', minutes: '30', requested: 'true', phone: 'iPhone 17' })).toEqual({
      phone: 'iPhone 17',
      requested: true,
      parameters: { title: 'Diş', start: '2026-01-31T11:00', minutes: 30 },
    });
  });

  it('counts a change nobody said was asked for as not asked for', () => {
    expect(read('reminders.add', { title: 'Süt' }).requested).toBe(false);
  });

  it.each([
    ['calendar.add', { title: 'Diş' }, 'calendar.add needs start'],
    ['alarm.set', { time: '7' }, 'time: must be HH:mm'],
    ['contacts.add', { name: 'Deneme' }, 'contacts.add needs number or email'],
    ['calendar.add', { title: 'Diş', start: '2026-01-31T11:00', attendees: ['a@example.com'] }, 'Unrecognized key'],
    ['app.open', { url: 'tel:155' }, 'cannot be opened this way'],
    ['app.open', { url: 'openchamber://connect' }, 'cannot be opened this way'],
    ['app.open', { url: 'example.com' }, 'must be a full link'],
  ])('refuses %s with %o', (action, input, message) => {
    expect(read(action, input).error).toContain(message);
  });

  it.each([
    ['https://example.com/a?b=c', false],
    ['spotify:', false],
    ['youtube://', false],
    ['shortcuts://run-shortcut?name=a', true],
    ['http://example.com', true],
  ])('opens %s with a question first: %s', (url, asks) => {
    expect(phoneAction('app.open').asksFor({ url })).toBe(asks);
  });
});

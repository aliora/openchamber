import { describe, expect, it } from 'vitest';
import { guardRule } from './guard.js';

const mail = (tool) => `mcp__claude_ai_Gmail__${tool}`;
const calendar = (tool) => `mcp__claude_ai_Google_Calendar__${tool}`;

describe('guardRule', () => {
  it.each([
    [mail('send_message'), { to: 'a@example.com' }, 'send-outside'],
    [mail('reply'), {}, 'send-outside'],
    [mail('forward'), {}, 'send-outside'],
    [mail('trash_thread'), {}, 'tool-delete'],
    [mail('delete_label'), {}, 'tool-delete'],
    [mail('mark_thread_spam'), {}, 'tool-delete'],
    [calendar('create_event'), { summary: 'x', attendees: [{ email: 'a@example.com' }] }, 'event-invite'],
    [calendar('create_event'), { event: { attendeeEmails: ['a@example.com'] } }, 'event-invite'],
    [calendar('update_event'), { eventId: '1', summary: 'x' }, 'event-invite'],
    [calendar('respond_to_event'), {}, 'event-invite'],
    [calendar('delete_event'), {}, 'tool-delete'],
    ['mcp__drive__share_file', {}, 'share-publish'],
    ['mcp__drive__request_access', {}, 'send-outside'],
    ['mcp__tracker__add_comment', {}, 'send-outside'],
    ['mcp__site__publish_website', {}, 'share-publish'],
    ['mcp__food__place_order', {}, 'payment-tool'],
    ['mcp__food__create_order', {}, 'payment-tool'],
    ['mcp__food__cancel_order', {}, 'payment-tool'],
    ['mcp__shop__checkout', {}, 'payment-tool'],
    ['mcp__gpu__gpu_rent', {}, 'payment-tool'],
    ['mcp__voice__agents_outbound_call', {}, 'send-outside'],
    ['mcp__voice__agents_submit_batch_call', {}, 'bulk-change'],
    ['mcp__voice__workspace_invite_member', {}, 'send-outside'],
    ['mcp__home__unlock_front_door', {}, 'security-device'],
    ['mcp__home__HassTurnOn', { name: 'Front door lock' }, 'security-device'],
    ['mcp__home__call_service', { domain: 'lock', service: 'unlock' }, 'security-device'],
    ['mcp__home__call_service', { entity_id: 'alarm_control_panel.home' }, 'security-device'],
    ['mcp__sheets__batch_clear_values', {}, 'bulk-change'],
    ['mcp__tasks__update_tasks', { taskIds: ['1', '2', '3'] }, 'bulk-change'],
    ['mcp__mail__search_and_delete', {}, 'tool-delete'],
    ['mcp__app__sendMessage', {}, 'send-outside'],
    ['mcp__app__apps_invoke', {}, 'opaque-tool'],
    ['mcp__app__frobnicate', undefined, 'unknown-tool'],
    ['mcp__weird', undefined, 'unknown-tool'],
    ['Bash', { command: 'osascript -e \'tell application "Mail" to send m\'' }, 'opaque-send'],
  ])('asks for %s %j', (tool, input, rule) => {
    expect(guardRule(tool, input)).toBe(rule);
  });

  it.each([
    [mail('search_threads'), {}],
    [mail('get_thread'), {}],
    [mail('list_labels'), {}],
    [mail('create_draft'), { to: ['a@example.com'] }],
    [mail('label_message'), {}],
    [mail('untrash_thread'), {}],
    [mail('unmark_thread_spam'), {}],
    [calendar('create_event'), { summary: 'x', attendees: [] }],
    [calendar('update_event'), { eventId: '1', notificationLevel: 'NONE' }],
    [calendar('list_events'), {}],
    [calendar('suggest_time'), { attendeeEmails: ['a@example.com'] }],
    ['mcp__drive__read_file_content', {}],
    ['mcp__sheets__update_values', { values: [[1], [2], [3], [4]] }],
    ['mcp__voice__agents_get_link', {}],
    ['mcp__home__HassTurnOn', { name: 'Living room lamp' }],
    ['mcp__food__list_orders', {}],
    ['Bash', { command: 'ls ~/mail' }],
    ['Write', { file_path: '/x' }],
  ])('leaves %s %j to the mode', (tool, input) => {
    expect(guardRule(tool, input)).toBeNull();
  });
});

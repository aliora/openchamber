import { describe, expect, test } from 'bun:test';

import { formatMessage, type I18nKey, type I18nParams } from '@/lib/i18n';
import { dict as en } from '@/lib/i18n/messages/en';

import { approvalTypeLabel } from './vega-approval-type';

const t = (key: I18nKey, params?: I18nParams) => formatMessage(en, key, params);

describe('approvalTypeLabel', () => {
  test("names Vega's own actions", () => {
    expect(approvalTypeLabel({ kind: 'send_to_session', irreversible: true }, t)).toBe('Messages to other sessions');
  });

  test('names a tool, and the rule that made it irreversible', () => {
    expect(approvalTypeLabel({ kind: 'permission', tool: 'bash', irreversible: false }, t)).toBe('Tool: bash');
    expect(approvalTypeLabel({ kind: 'permission', tool: 'bash', rule: 'delete-rm', irreversible: true }, t)).toBe('Tool: bash · delete-rm');
    expect(approvalTypeLabel({ kind: 'reply_permission', tool: 'edit', irreversible: false }, t)).toBe('Replies to session permissions · Tool: edit');
  });

  test('names every reason a message is irreversible', () => {
    expect(approvalTypeLabel({ kind: 'send_to_session', rule: 'delete+unattended', irreversible: true }, t)).toBe('Messages to other sessions · deleting + runs tools without asking');
    expect(approvalTypeLabel({ kind: 'permission', tool: 'bash', rule: 'delete-rm+git-push-force', irreversible: true }, t)).toBe('Tool: bash · delete-rm + git-push-force');
  });

  test('shows the raw kind of a newer server', () => {
    expect(approvalTypeLabel({ kind: 'make_coffee', irreversible: false }, t)).toBe('make_coffee');
  });
});

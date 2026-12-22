import type { I18nKey, useI18n } from '@/lib/i18n';

import type { VegaApprovalType } from './vega-client';

const KIND_LABELS = new Map<string, I18nKey>([
  ['answer_question', 'vega.approvalType.answerQuestion'],
  ['reply_permission', 'vega.approvalType.replyPermission'],
  ['send_to_session', 'vega.approvalType.sendToSession'],
  ['run_scheduled', 'vega.approvalType.runScheduled'],
  ['toggle_scheduled', 'vega.approvalType.toggleScheduled'],
  ['change_setting', 'vega.approvalType.changeSetting'],
]);

const RULE_LABELS = new Map<string, I18nKey>([
  ['delete', 'vega.approvalRule.delete'],
  ['push', 'vega.approvalRule.push'],
  ['deploy', 'vega.approvalRule.deploy'],
  ['payment', 'vega.approvalRule.payment'],
  ['unattended', 'vega.approvalRule.unattended'],
]);

/** What an always-approve rule covers, in words: the kind of action, plus the tool and every rule that caught it. */
export const approvalTypeLabel = ({ kind, tool, rule }: VegaApprovalType, t: ReturnType<typeof useI18n>['t']): string => {
  const kindKey = KIND_LABELS.get(kind);
  const toolLabel = tool ? t('vega.approvalType.tool', { tool }) : null;
  const ruleLabel = rule?.split('+').map((name) => {
    const key = RULE_LABELS.get(name);
    return key ? t(key) : name;
  }).join(' + ');
  return [kindKey ? t(kindKey) : toolLabel ? null : kind, toolLabel, ruleLabel].filter(Boolean).join(' · ');
};

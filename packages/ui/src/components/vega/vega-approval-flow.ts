import type { IconName } from '@/components/icon/icons';
import type { I18nKey } from '@/lib/i18n';
import type { VegaGrantMethod } from '@/lib/vega/vega-client';
import type { VegaOwnerCheck } from '@/lib/vega/vega-owner-check';

export type VegaApprovalPhase = 'idle' | 'verifying' | 'locked' | 'approved';

type VerifyResult = 'confirmed' | 'denied' | 'unavailable';

type VerifyOutcome =
  | { phase: 'approved'; method: VegaGrantMethod }
  | { phase: 'idle' | 'locked'; check: VegaOwnerCheck };

/** Where the sheet goes after the owner check answered one press of Approve. */
export const afterOwnerCheck = (check: VegaOwnerCheck, result: VerifyResult, irreversible: boolean): VerifyOutcome => {
  if (result === 'confirmed') return { phase: 'approved', method: check === 'click' ? 'button' : 'faceid' };
  if (result === 'denied') return { phase: 'idle', check };
  // Face ID without a passcode cannot stand in for the owner on an irreversible action.
  if (check === 'faceid' && irreversible) return { phase: 'locked', check };
  return { phase: 'idle', check: 'click' };
};

export const approveLabelKey = (check: VegaOwnerCheck | null): I18nKey => {
  if (check === 'touchid' || check === 'webauthn') return 'vega.sheet.touchId';
  if (check === 'faceid') return 'vega.sheet.faceId';
  return 'vega.pending.approve';
};

export const approveIconName = (check: VegaOwnerCheck | null, phase: VegaApprovalPhase): IconName | null => {
  if (phase === 'verifying') return 'loader';
  if (phase === 'locked') return 'lock';
  if (check === 'touchid' || check === 'webauthn') return 'fingerprint';
  if (check === 'faceid') return 'scan-2';
  return null;
};

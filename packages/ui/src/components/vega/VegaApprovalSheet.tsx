import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';
import type { VegaGrantMethod, VegaPendingItem } from '@/lib/vega/vega-client';
import { drawVegaAttention } from '@/lib/vega/vega-desktop';
import { detectOwnerCheck, verifyOwner, type VegaOwnerCheck } from '@/lib/vega/vega-owner-check';
import { cn } from '@/lib/utils';

import { afterOwnerCheck, approveIconName, approveLabelKey, type VegaApprovalPhase } from './vega-approval-flow';

const APPROVED_HOLD_MS = 700;

/**
 * The approval dialog for one permission: what Vega wants to do, and Approve or Deny.
 * Approve asks for Touch ID (Face ID in the iOS app) where the device has it, else the
 * click is the approval. Esc and a click outside deny. An irreversible action is red
 * and asks every time.
 */
export const VegaApprovalSheet: React.FC<{
  item: VegaPendingItem;
  hostLabel: string | null;
  /** The first approval of a conversation also opens the conversation grant. */
  opensGrant: boolean;
  onApprove: (method: VegaGrantMethod) => boolean;
  onDeny: () => void;
  onDone: () => void;
}> = ({ item, hostLabel, opensGrant, onApprove, onDeny, onDone }) => {
  const { t } = useI18n();
  const [check, setCheck] = React.useState<VegaOwnerCheck | null>(null);
  const [phase, setPhase] = React.useState<VegaApprovalPhase>('idle');
  const settledRef = React.useRef(false);
  const mountedRef = React.useRef(true);
  const irreversible = item.irreversible;

  React.useEffect(() => {
    mountedRef.current = true;
    drawVegaAttention();
    void detectOwnerCheck().then((owner) => {
      if (mountedRef.current) setCheck(owner);
    });
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const deny = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onDeny();
  };

  const approve = async () => {
    if (!check || settledRef.current || phase !== 'idle') return;
    setPhase('verifying');
    const result = await verifyOwner(check, t('vega.pending.authReason', { title: item.title }));
    if (!mountedRef.current || settledRef.current) return;
    const outcome = afterOwnerCheck(check, result, irreversible);
    if (outcome.phase !== 'approved') {
      setCheck(outcome.check);
      setPhase(outcome.phase);
      return;
    }
    if (!onApprove(outcome.method)) {
      setPhase('idle');
      return;
    }
    settledRef.current = true;
    setPhase('approved');
    window.setTimeout(onDone, APPROVED_HOLD_MS);
  };

  const note = phase === 'locked' ? t('vega.sheet.locked') : opensGrant && !irreversible ? t('vega.sheet.grantHint') : null;
  const approveIcon = approveIconName(check, phase);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) deny(); }}>
      <DialogContent showCloseButton={false} className="max-w-sm gap-0 p-5">
        <DialogTitle className="flex items-center gap-2 leading-snug">
          {irreversible ? <Icon name="alert" className="size-4 shrink-0 text-[var(--status-error)]" /> : null}
          {item.title}
        </DialogTitle>
        <DialogDescription className={cn('mt-1.5', irreversible ? 'font-medium text-[var(--status-error)]' : 'text-muted-foreground')}>
          {irreversible ? t('vega.sheet.irreversible') : t('vega.sheet.title')}
          {hostLabel ? ` · ${hostLabel}` : null}
        </DialogDescription>
        {item.detail ? (
          <pre className="oc-tile-inset mt-3 max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-lg px-3 py-2 typography-code text-foreground select-text">
            {item.detail}
          </pre>
        ) : null}
        {note ? (
          <p role="status" className={cn('mt-3 typography-meta', phase === 'locked' ? 'text-[var(--status-error)]' : 'text-muted-foreground')}>
            {note}
          </p>
        ) : null}
        {phase === 'approved' ? (
          <p role="status" className="mt-5 flex h-8 items-center justify-end gap-1.5 typography-ui-label font-semibold text-[var(--status-success-text)]">
            <Icon name="check" className="size-4" />
            {t('vega.sheet.approved')}
          </p>
        ) : (
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" autoFocus={irreversible} onClick={deny}>
              {t('vega.pending.deny')}
            </Button>
            <Button
              variant={irreversible ? 'destructive' : 'default'}
              autoFocus={!irreversible}
              disabled={!check || phase !== 'idle'}
              aria-busy={phase === 'verifying'}
              onClick={() => void approve()}
            >
              {approveIcon ? <Icon name={approveIcon} className={cn(phase === 'verifying' && 'animate-spin')} /> : null}
              {t(approveLabelKey(check))}
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

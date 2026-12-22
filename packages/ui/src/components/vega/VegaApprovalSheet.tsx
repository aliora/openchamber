import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';
import { approvalTypeLabel } from '@/lib/vega/vega-approval-type';
import type { VegaGrantMethod, VegaPendingItem } from '@/lib/vega/vega-client';
import { drawVegaAttention } from '@/lib/vega/vega-desktop';
import { detectOwnerCheck, verifyOwner, type VegaOwnerCheck } from '@/lib/vega/vega-owner-check';
import { cn } from '@/lib/utils';

import { afterOwnerCheck, approveIconName, approveLabelKey, type VegaApprovalPhase } from './vega-approval-flow';

const APPROVED_HOLD_MS = 700;
const MOTION = 'duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:duration-200';
/** Narrow screens get a bottom sheet that slides up; wider ones a card that fades in and grows a little. */
const SHEET_MOTION = cn(
  MOTION,
  'transition-[opacity,scale,translate] data-[starting-style]:scale-[0.96] data-[ending-style]:scale-[0.96]',
  'max-sm:data-[starting-style]:scale-100 max-sm:data-[ending-style]:scale-100',
  'motion-safe:max-sm:data-[starting-style]:translate-y-full motion-safe:max-sm:data-[ending-style]:translate-y-full',
  'motion-reduce:data-[starting-style]:scale-100 motion-reduce:data-[ending-style]:scale-100',
);
// Fading the backdrop alone switches its blur on in one frame, so the blur radius moves with it.
const BACKDROP_MOTION = cn(
  MOTION,
  'transition-[opacity,backdrop-filter] data-[starting-style]:[backdrop-filter:blur(0px)]! data-[ending-style]:[backdrop-filter:blur(0px)]!',
);

type ApproveHandler = (item: VegaPendingItem, always: boolean, method: VegaGrantMethod) => boolean;

const ApprovalCard: React.FC<{
  item: VegaPendingItem;
  /** False while the card is closing; a Touch ID answer that lands then approves nothing. */
  open: boolean;
  hostLabel: string | null;
  canAlwaysApprove: boolean;
  onApprove: ApproveHandler;
  onDeny: (item: VegaPendingItem) => void;
  onDone: () => void;
  failedReply: { itemId: string } | null;
}> = ({ item, open, hostLabel, canAlwaysApprove, onApprove, onDeny, onDone, failedReply }) => {
  const { t } = useI18n();
  const [check, setCheck] = React.useState<VegaOwnerCheck | null>(null);
  const [phase, setPhase] = React.useState<VegaApprovalPhase>('idle');
  const [always, setAlways] = React.useState(false);
  const openRef = React.useRef(open);
  const irreversible = item.irreversible;

  React.useEffect(() => {
    openRef.current = open;
    return () => {
      openRef.current = false;
    };
  }, [open]);

  React.useEffect(() => {
    drawVegaAttention();
    void detectOwnerCheck().then(setCheck);
  }, []);

  const doneTimer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => {
    if (failedReply?.itemId !== item.id) return;
    window.clearTimeout(doneTimer.current);
    setPhase('idle');
  }, [failedReply, item.id]);

  const approve = async (forAlways: boolean) => {
    if (!check || !openRef.current || phase !== 'idle') return;
    setAlways(forAlways);
    setPhase('verifying');
    const result = await verifyOwner(check, t('vega.pending.authReason', { title: item.title }));
    if (!openRef.current) return;
    const outcome = afterOwnerCheck(check, result, irreversible);
    if (outcome.phase !== 'approved') {
      setCheck(outcome.check);
      setPhase(outcome.phase);
      return;
    }
    if (!onApprove(item, forAlways, outcome.method)) {
      setPhase('idle');
      return;
    }
    setPhase('approved');
    doneTimer.current = window.setTimeout(onDone, APPROVED_HOLD_MS);
  };

  const alwaysType = canAlwaysApprove ? item.approvalType : undefined;
  const note = phase === 'locked'
    ? t('vega.sheet.locked')
    : alwaysType ? t('vega.sheet.alwaysHint', { type: approvalTypeLabel(alwaysType, t) }) : null;
  const buttonIcon = (forAlways: boolean) => {
    const waiting = phase === 'verifying' && always === forAlways;
    const name = approveIconName(check, phase === 'verifying' && !waiting ? 'idle' : phase);
    return name ? <Icon name={name} className={cn(waiting && 'animate-spin')} /> : null;
  };
  const approved = phase === 'approved';
  const approveDisabled = !check || phase !== 'idle';

  return (
    <>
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
      <div className="mt-5 grid">
        <div
          inert={approved}
          className={cn('col-start-1 row-start-1 grid grid-cols-2 gap-2 transition-opacity duration-200 motion-reduce:transition-none', approved && 'opacity-0')}
        >
          <Button
            className="col-span-2 max-sm:h-11"
            variant={irreversible ? 'destructive' : 'default'}
            autoFocus={!irreversible}
            disabled={approveDisabled}
            aria-busy={phase === 'verifying' && !always}
            onClick={() => void approve(false)}
          >
            {buttonIcon(false)}
            {t(approveLabelKey(check))}
          </Button>
          <Button
            className={cn('max-sm:h-11', !alwaysType && 'col-span-2')}
            variant="ghost"
            autoFocus={irreversible}
            onClick={() => onDeny(item)}
          >
            {t('vega.pending.deny')}
          </Button>
          {alwaysType ? (
            <Button
              className="max-sm:h-11"
              variant="outline"
              disabled={approveDisabled}
              aria-busy={phase === 'verifying' && always}
              onClick={() => void approve(true)}
            >
              {buttonIcon(true)}
              {t('vega.sheet.alwaysApprove')}
            </Button>
          ) : null}
          {note ? (
            <p role="status" className={cn('col-span-2 mt-1 typography-meta', phase === 'locked' ? 'text-[var(--status-error)]' : 'text-muted-foreground')}>
              {note}
            </p>
          ) : null}
        </div>
        {approved ? (
          <p role="status" className="col-start-1 row-start-1 flex items-center justify-center gap-1.5 typography-ui-label font-semibold text-[var(--status-success-text)]">
            <Icon name="check" className="size-4" />
            {t('vega.sheet.approved')}
          </p>
        ) : null}
      </div>
    </>
  );
};

/**
 * The approval card for the permission Vega waits on: Approve, Deny or Always approve. Both approvals
 * ask for Touch ID (Face ID in the iOS app) where the device has it, else the click is the approval.
 * Esc and a click outside deny. It stays mounted without an item, so the card animates in and out.
 */
export const VegaApprovalSheet: React.FC<{
  item: VegaPendingItem | null;
  hostLabelOf: (item: VegaPendingItem) => string | null;
  canAlwaysApprove: boolean;
  onApprove: ApproveHandler;
  onDeny: (item: VegaPendingItem) => void;
  onDone: () => void;
  failedReply: { itemId: string } | null;
}> = ({ item, hostLabelOf, ...actions }) => {
  // The card on screen: it outlives its item until the closing animation ends, then the next item opens.
  const [shown, setShown] = React.useState<VegaPendingItem | null>(null);
  const open = shown !== null && item?.id === shown.id;

  React.useEffect(() => {
    if (item && !shown) setShown(item);
  }, [item, shown]);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => { if (!nextOpen && shown) actions.onDeny(shown); }}
      onOpenChangeComplete={(isOpen) => { if (!isOpen) setShown(null); }}
    >
      <DialogContent
        showCloseButton={false}
        className={cn('max-w-sm gap-0 p-5 max-sm:max-w-none', SHEET_MOTION)}
        backdropProps={{ className: cn('rounded-none', BACKDROP_MOTION) }}
        layerClassName="max-sm:items-end max-sm:p-2 max-sm:pb-[max(0.5rem,var(--oc-safe-area-bottom,0px))]"
      >
        {shown ? <ApprovalCard key={shown.id} item={shown} open={open} hostLabel={hostLabelOf(shown)} {...actions} /> : null}
      </DialogContent>
    </Dialog>
  );
};

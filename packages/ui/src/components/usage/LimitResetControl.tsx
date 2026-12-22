import React from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui';
import { useRunInTerminal, type RunInTerminal } from '@/hooks/useRunInTerminal';
import { readFocusedHostId, useFocusedHostId } from '@/lib/hosts/runtime/useFocusedHostId';
import { useI18n } from '@/lib/i18n';
import { formatQuotaResetLabel } from '@/lib/quota';
import { claimLimitReset, type LimitResetOutcome } from '@/lib/quota/claimLimitReset';
import { readLimitResetCommand } from '@/lib/quota/limitResetTerminal';
import { openExternalUrl } from '@/lib/url';
import { cn } from '@/lib/utils';
import { useQuotaStore } from '@/stores/useQuotaStore';
import { useUIStore } from '@/stores/useUIStore';
import type { LimitReset } from '@/types';

const RESET_PAGE_URL = 'https://clau.de/reset';

type LimitResetRowContent = {
  label: string;
  note: string | null;
  tooltip?: string;
  actionLabel: string;
  actionAriaLabel?: string;
  onAction: () => void;
};

const ROW_LABELS = {
  full: 'limitReset.row.full',
  session: 'limitReset.row.session',
  weekly: 'limitReset.row.weekly',
  fable: 'limitReset.row.fable',
} as const;

const EFFECTS = {
  full: 'limitReset.dialog.effectFull',
  session: 'limitReset.dialog.effectSession',
  weekly: 'limitReset.dialog.effectWeekly',
  fable: 'limitReset.dialog.effectFable',
} as const;

const HELD_NOTES = {
  needsLimit: 'limitReset.row.needsLimit',
  blocked: 'limitReset.row.blocked',
  unconfirmed: 'limitReset.row.unconfirmed',
} as const;

const failureMessage = ({ outcome, reason }: LimitResetOutcome) => {
  if (outcome === 'unconfirmed') return 'limitReset.dialog.unconfirmed';
  if (reason === 'already_used') return 'limitReset.dialog.alreadyUsed';
  if (reason === 'not_limited') return 'limitReset.dialog.needsLimit';
  return 'limitReset.dialog.refused';
};

/**
 * Claude's one-time limit reset: a row for an unused reset behind a two-step
 * confirmation, or a way into Claude Code's own reset screen when it cannot be
 * used here. Without a terminal it links to the reset page. Each usage surface
 * draws the row in its own vocabulary.
 */
export const LimitResetControl: React.FC<{
  accountName: string;
  accountId?: string;
  limitReset: LimitReset | null;
  children: (row: LimitResetRowContent) => React.ReactNode;
}> = ({ accountName, accountId = 'default', limitReset, children }) => {
  const { t } = useI18n();
  const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
  const [open, setOpen] = React.useState(false);
  // The dialog outlives the offer: reading usage again after the request withdraws it.
  const [offered, setOffered] = React.useState<LimitReset | null>(null);
  const sendingRef = React.useRef(false);
  const runInTerminal = useRunInTerminal();
  const focusedHostId = useFocusedHostId();
  // The account belongs to this machine, so focusing another one closes the window.
  const [terminalHostId, setTerminalHostId] = React.useState<string | null>(null);

  const formatDate = (timestamp: number) => formatQuotaResetLabel(timestamp, null, timeFormatPreference);

  const rowContent = (): LimitResetRowContent => {
    const page = {
      tooltip: t('limitReset.row.pageTooltip', { account: accountName }),
      actionLabel: t('limitReset.row.page'),
      onAction: () => void openExternalUrl(RESET_PAGE_URL),
    };
    const claudeCode = runInTerminal ? {
      tooltip: t('limitReset.terminal.effect'),
      actionLabel: t('limitReset.row.claudeCode'),
      actionAriaLabel: t('limitReset.row.claudeCodeAria', { account: accountName }),
      onAction: () => setTerminalHostId(focusedHostId),
    } : null;
    // A rate-limited read repeats the last answer for up to an hour, past the expiry.
    if (!limitReset || (limitReset.expiresAt !== null && limitReset.expiresAt <= Date.now())) {
      return claudeCode
        ? { ...claudeCode, label: t('limitReset.row.none'), note: t('limitReset.row.claudeCodeNote') }
        : { ...page, label: t('limitReset.row.none'), note: t('limitReset.row.pageNote') };
    }
    const label = t(ROW_LABELS[limitReset.kind]);
    const expiry = limitReset.expiresAt === null ? null : t('limitReset.row.until', { date: formatDate(limitReset.expiresAt) });
    if (limitReset.status === 'page') return { ...page, label, note: expiry };
    // This one may be spent already: look it up, do not try another.
    if (limitReset.status === 'unconfirmed') return { ...page, label, note: t(HELD_NOTES.unconfirmed) };
    if (limitReset.status !== 'ready') return { ...(claudeCode ?? page), label, note: t(HELD_NOTES[limitReset.status]) };
    return {
      label,
      note: expiry,
      actionLabel: t('limitReset.row.use'),
      actionAriaLabel: t('limitReset.row.useAria', { account: accountName }),
      onAction: () => {
        setOffered(limitReset);
        setOpen(true);
      },
    };
  };

  return (
    <>
      {children(rowContent())}
      <Dialog open={open} onOpenChange={(next) => { if (!sendingRef.current) setOpen(next); }}>
        <DialogContent className="max-w-sm">
          {offered ? (
            <LimitResetConfirmation
              accountName={accountName}
              accountId={accountId}
              limitReset={offered}
              weeklyResetDate={offered.weeklyResetsAt === null ? null : formatDate(offered.weeklyResetsAt)}
              sendingRef={sendingRef}
              onClose={() => setOpen(false)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {runInTerminal ? (
        <Dialog open={terminalHostId === focusedHostId} onOpenChange={(next) => { if (!next) setTerminalHostId(null); }}>
          <DialogContent className="max-w-sm">
            <LimitResetTerminal
              accountName={accountName}
              accountId={accountId}
              runInTerminal={runInTerminal}
              onClose={() => setTerminalHostId(null)}
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
};

/** Opens Claude Code on its own reset screen. The last step stays there: nothing is sent from here. */
const LimitResetTerminal: React.FC<{
  accountName: string;
  accountId: string;
  runInTerminal: RunInTerminal;
  onClose: () => void;
}> = ({ accountName, accountId, runInTerminal, onClose }) => {
  const { t } = useI18n();
  const fetchProviderQuota = useQuotaStore((state) => state.fetchProviderQuota);
  const [step, setStep] = React.useState<'review' | 'opening' | 'unavailable'>('review');
  const closedRef = React.useRef(false);
  React.useEffect(() => {
    closedRef.current = false;
    return () => { closedRef.current = true; };
  }, []);

  const openTerminal = async () => {
    const hostId = readFocusedHostId();
    setStep('opening');
    const command = await readLimitResetCommand(accountId);
    if (closedRef.current || readFocusedHostId() !== hostId) return;
    if (!command) {
      setStep('unavailable');
      return;
    }
    onClose();
    try {
      // Its own terminal each time: a shared one opens blank on a second device, and Enter there would go unseen.
      await runInTerminal(command, `limit-reset-${accountId}-${crypto.randomUUID()}`, accountName);
    } catch {
      // The terminal tab itself shows why it did not start or was lost.
    }
    void fetchProviderQuota('claude');
  };

  const unavailable = step === 'unavailable';
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('limitReset.terminal.title')}</DialogTitle>
        <DialogDescription render={<div />} className="space-y-2">
          <p className="font-medium text-foreground">{accountName}</p>
          {unavailable ? (
            <>
              <p role="alert">{t('limitReset.terminal.unavailable')}</p>
              <p>{t('limitReset.row.pageTooltip', { account: accountName })}</p>
            </>
          ) : (
            <>
              <p>{t('limitReset.terminal.effect')}</p>
              <p className="text-[var(--status-warning)]">{t('limitReset.terminal.warning')}</p>
            </>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button size="sm" variant="ghost" onClick={onClose}>{t('limitReset.dialog.cancel')}</Button>
        {unavailable ? (
          <Button size="sm" onClick={() => { void openExternalUrl(RESET_PAGE_URL); onClose(); }}>{t('limitReset.dialog.openPage')}</Button>
        ) : (
          <Button size="sm" disabled={step === 'opening'} onClick={() => void openTerminal()}>{t('limitReset.terminal.open')}</Button>
        )}
      </DialogFooter>
    </>
  );
};

const LimitResetConfirmation: React.FC<{
  accountName: string;
  accountId: string;
  limitReset: LimitReset;
  weeklyResetDate: string | null;
  sendingRef: React.RefObject<boolean>;
  onClose: () => void;
}> = ({ accountName, accountId, limitReset, weeklyResetDate, sendingRef, onClose }) => {
  const { t } = useI18n();
  const fetchProviderQuota = useQuotaStore((state) => state.fetchProviderQuota);
  const [step, setStep] = React.useState<'review' | 'confirm' | 'sending' | 'failed'>('review');
  const [failure, setFailure] = React.useState<LimitResetOutcome>({ outcome: 'unconfirmed' });
  const [openFailed, setOpenFailed] = React.useState(false);

  const sendReset = async (event: React.MouseEvent) => {
    // A double click on Continue lands its second click here.
    if (event.detail > 1 || sendingRef.current) return;
    sendingRef.current = true;
    setStep('sending');
    const outcome = await claimLimitReset({ accountId, grantId: limitReset.grantId });
    sendingRef.current = false;
    void fetchProviderQuota('claude');
    if (outcome.outcome === 'reset') {
      toast.success(t('limitReset.dialog.done'));
      onClose();
      return;
    }
    setFailure(outcome);
    setStep('failed');
  };

  const openResetPage = async () => {
    setOpenFailed(false);
    if (!await openExternalUrl(RESET_PAGE_URL)) {
      setOpenFailed(true);
      return;
    }
    window.addEventListener('focus', () => void fetchProviderQuota('claude'), { once: true });
    onClose();
  };

  const confirming = step === 'confirm' || step === 'sending';
  const title = {
    review: t('limitReset.dialog.title'),
    confirm: t('limitReset.dialog.confirmTitle'),
    sending: t('limitReset.dialog.confirmTitle'),
    failed: failure.outcome === 'unconfirmed' ? t('limitReset.dialog.unclearTitle') : t('limitReset.dialog.failedTitle'),
  }[step];

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {/* The steps share one cell, so the window keeps its height between them. */}
        <DialogDescription render={<div />} className="grid [&>*]:[grid-area:1/1]">
          <div className={cn('space-y-2', step !== 'review' && 'invisible')}>
            <p>{t(EFFECTS[limitReset.kind])}</p>
            <p>{t('limitReset.dialog.once', { account: accountName })}</p>
            {limitReset.kind === 'session' ? null : (
              <p>
                {weeklyResetDate
                  ? t('limitReset.dialog.weekly', { date: weeklyResetDate })
                  : t('limitReset.dialog.weeklyUnknown')}
              </p>
            )}
          </div>
          <p className={cn(!confirming && 'invisible')}>{t('limitReset.dialog.confirm', { account: accountName })}</p>
          <p role="alert">{step === 'failed' ? t(failureMessage(failure)) : null}</p>
        </DialogDescription>
      </DialogHeader>
      <p role="alert" className="min-h-4 text-center typography-micro text-[var(--status-error)] sm:text-start">
        {openFailed ? t('limitReset.dialog.openFailed') : null}
      </p>
      {step === 'review' ? (
        <DialogFooter key="review">
          <Button size="sm" variant="ghost" onClick={onClose}>{t('limitReset.dialog.cancel')}</Button>
          <Button size="sm" onClick={() => setStep('confirm')}>{t('limitReset.dialog.continue')}</Button>
        </DialogFooter>
      ) : null}
      {confirming ? (
        <DialogFooter key="confirm">
          <Button autoFocus size="sm" variant="ghost" disabled={step === 'sending'} onClick={() => setStep('review')}>{t('limitReset.dialog.back')}</Button>
          <Button size="sm" disabled={step === 'sending'} onClick={(event) => void sendReset(event)}>
            {step === 'sending' ? t('limitReset.dialog.working') : t('limitReset.row.use')}
          </Button>
        </DialogFooter>
      ) : null}
      {step === 'failed' ? (
        <DialogFooter key="failed">
          <Button size="sm" variant="ghost" onClick={onClose}>{t('limitReset.dialog.close')}</Button>
          <Button size="sm" onClick={() => void openResetPage()}>{t('limitReset.dialog.openPage')}</Button>
        </DialogFooter>
      ) : null}
    </>
  );
};

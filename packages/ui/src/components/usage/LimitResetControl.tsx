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
import { useI18n } from '@/lib/i18n';
import { formatQuotaResetLabel } from '@/lib/quota';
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

/**
 * Claude's one-time limit reset: a row for an unused reset behind a two-step
 * confirmation, or a plain link to the reset page when none is reported. Each
 * usage surface draws the row in its own vocabulary.
 *
 * OpenChamber never spends the reset. Anthropic documents no request for it, so
 * the user finishes on claude.ai.
 */
export const LimitResetControl: React.FC<{
  accountName: string;
  limitReset: LimitReset | null;
  children: (row: LimitResetRowContent) => React.ReactNode;
}> = ({ accountName, limitReset, children }) => {
  const { t } = useI18n();
  const timeFormatPreference = useUIStore((state) => state.timeFormatPreference);
  const [open, setOpen] = React.useState(false);

  // A rate-limited read repeats the last answer for up to an hour, past the expiry.
  const usable = limitReset && (limitReset.expiresAt === null || limitReset.expiresAt > Date.now());
  if (!usable) {
    return children({
      label: t('limitReset.row.none'),
      note: t('limitReset.row.pageNote'),
      tooltip: t('limitReset.row.pageTooltip', { account: accountName }),
      actionLabel: t('limitReset.row.page'),
      onAction: () => void openExternalUrl(RESET_PAGE_URL),
    });
  }

  const formatDate = (timestamp: number) => formatQuotaResetLabel(timestamp, null, timeFormatPreference);
  return (
    <>
      {children({
        label: t('limitReset.row.full'),
        note: limitReset.expiresAt === null ? null : t('limitReset.row.until', { date: formatDate(limitReset.expiresAt) }),
        actionLabel: t('limitReset.row.use'),
        actionAriaLabel: t('limitReset.row.useAria', { account: accountName }),
        onAction: () => setOpen(true),
      })}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <LimitResetConfirmation
            accountName={accountName}
            weeklyResetDate={limitReset.weeklyResetsAt === null ? null : formatDate(limitReset.weeklyResetsAt)}
            onClose={() => setOpen(false)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
};

const LimitResetConfirmation: React.FC<{
  accountName: string;
  weeklyResetDate: string | null;
  onClose: () => void;
}> = ({ accountName, weeklyResetDate, onClose }) => {
  const { t } = useI18n();
  const fetchProviderQuota = useQuotaStore((state) => state.fetchProviderQuota);
  const [confirming, setConfirming] = React.useState(false);
  const [openFailed, setOpenFailed] = React.useState(false);
  const openingRef = React.useRef(false);

  const openResetPage = async (event: React.MouseEvent) => {
    // A double click on Continue lands its second click here.
    if (event.detail > 1 || openingRef.current) return;
    openingRef.current = true;
    setOpenFailed(false);
    const opened = await openExternalUrl(RESET_PAGE_URL);
    openingRef.current = false;
    if (!opened) {
      setOpenFailed(true);
      return;
    }
    window.addEventListener('focus', () => void fetchProviderQuota('claude'), { once: true });
    onClose();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{confirming ? t('limitReset.dialog.confirmTitle') : t('limitReset.dialog.title')}</DialogTitle>
        {/* Both steps share one cell, so the window keeps its height between them. */}
        <DialogDescription render={<div />} className="grid [&>*]:[grid-area:1/1]">
          <div className={cn('space-y-2', confirming && 'invisible')}>
            <p>{t('limitReset.dialog.once', { account: accountName })}</p>
            <p>
              {weeklyResetDate
                ? t('limitReset.dialog.weekly', { date: weeklyResetDate })
                : t('limitReset.dialog.weeklyUnknown')}
            </p>
          </div>
          <div className={cn('space-y-2', !confirming && 'invisible')}>
            <p>{t('limitReset.dialog.confirm', { account: accountName })}</p>
            <p>{t('limitReset.dialog.checkAccount')}</p>
          </div>
        </DialogDescription>
      </DialogHeader>
      <p role="alert" className="min-h-4 text-center typography-micro text-[var(--status-error)] sm:text-start">
        {openFailed ? t('limitReset.dialog.openFailed') : null}
      </p>
      {confirming ? (
        <DialogFooter key="confirm">
          <Button autoFocus size="sm" variant="ghost" onClick={() => setConfirming(false)}>{t('limitReset.dialog.back')}</Button>
          <Button size="sm" onClick={(event) => void openResetPage(event)}>{t('limitReset.dialog.openPage')}</Button>
        </DialogFooter>
      ) : (
        <DialogFooter key="review">
          <Button size="sm" variant="ghost" onClick={onClose}>{t('limitReset.dialog.cancel')}</Button>
          <Button size="sm" onClick={() => setConfirming(true)}>{t('limitReset.dialog.continue')}</Button>
        </DialogFooter>
      )}
    </>
  );
};

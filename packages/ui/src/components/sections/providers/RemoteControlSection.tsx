import React from 'react';
import { SETTINGS_HELPER_CLASS, SETTINGS_SELECT_ROW_TRIGGER_CLASS, SettingsCheckboxRow, SettingsFieldRow, SettingsSection, SettingsStackedField } from '@/components/sections/shared/SettingsSection';
import { SettingsCardPill, type SettingsCardTone } from '@/components/sections/shared/SettingsCards';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { changeRemoteControl, fetchRemoteControl, restartRemoteControl, trustRemoteControlFolder, type RemoteControlChange, type RemoteControlReason, type RemoteControlStatus } from '@/lib/claudeRemoteControl';
import { engineAccountName, fetchEngineAccounts, subscribeEngineAccountChanges, type EngineAccount } from '@/lib/engineAccounts';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { useScopedHostRuntime } from './engineHost';

const POLL_MS = 3000;

const STATE_VIEW: Record<RemoteControlStatus['state'], { label: I18nKey; tone: SettingsCardTone }> = {
  stopped: { label: 'engines.remoteControl.state.stopped', tone: 'neutral' },
  starting: { label: 'engines.remoteControl.state.starting', tone: 'info' },
  running: { label: 'engines.remoteControl.state.running', tone: 'success' },
  restarting: { label: 'engines.remoteControl.state.restarting', tone: 'warning' },
  blocked: { label: 'engines.remoteControl.state.blocked', tone: 'error' },
};

const REASON_LABEL: Record<RemoteControlReason, I18nKey> = {
  'cli-missing': 'engines.remoteControl.reason.cliMissing',
  'cli-too-old': 'engines.remoteControl.reason.cliTooOld',
  'signed-out': 'engines.remoteControl.reason.signedOut',
  'org-policy': 'engines.remoteControl.reason.orgPolicy',
  'untrusted-folder': 'engines.remoteControl.reason.untrustedFolder',
  'no-consent': 'engines.remoteControl.reason.noConsent',
  'home-folder': 'engines.remoteControl.reason.homeFolder',
  'folder-missing': 'engines.remoteControl.reason.folderMissing',
  'account-invalid': 'engines.remoteControl.reason.accountInvalid',
};

export const RemoteControlSection: React.FC = () => {
  const { t } = useI18n();
  const host = useScopedHostRuntime();
  const [status, setStatus] = React.useState<RemoteControlStatus | null>(null);
  const [accounts, setAccounts] = React.useState<EngineAccount[]>([]);
  const [folder, setFolder] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let disposed = false;
    const load = () => host.run(fetchRemoteControl).then((next) => { if (!disposed) setStatus(next); }, (reason: unknown) => {
      if (!disposed) setError(reason instanceof Error ? reason.message : t('engines.remoteControl.failed'));
    });
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => { disposed = true; clearInterval(timer); };
  }, [host, t]);

  React.useEffect(() => {
    let disposed = false;
    const load = () => host.run(() => fetchEngineAccounts('claude')).then((next) => { if (!disposed) setAccounts(next.data); }, () => {});
    void load();
    const unsubscribe = host.run(() => subscribeEngineAccountChanges(() => void load()));
    return () => { disposed = true; unsubscribe(); };
  }, [host]);

  React.useEffect(() => { setFolder(status?.directory ?? ''); }, [status?.directory]);

  const run = async (action: () => Promise<RemoteControlStatus>) => {
    setBusy(true);
    setError(null);
    try { setStatus(await host.run(action)); }
    catch (reason: unknown) { setError(reason instanceof Error ? reason.message : t('engines.remoteControl.failed')); }
    finally { setBusy(false); }
  };
  const change = (next: RemoteControlChange) => run(() => changeRemoteControl(next));

  if (!status) {
    return (
      <SettingsSection title={t('engines.remoteControl.title')} info={t('engines.remoteControl.info')}>
        <p className={SETTINGS_HELPER_CLASS}>{error ?? t('common.loading')}</p>
      </SettingsSection>
    );
  }

  const state = STATE_VIEW[status.state];
  const savedFolder = status.directory ?? '';
  const signedInAs = status.account?.email ?? (status.account ? engineAccountName(status.account, t('engines.accounts.ambient')) : null);

  return (
    <SettingsSection title={t('engines.remoteControl.title')} info={t('engines.remoteControl.info')} contentClassName="space-y-3">
      <SettingsCheckboxRow
        checked={status.enabled}
        disabled={busy}
        onChange={(enabled) => void change({ enabled })}
        label={t('engines.remoteControl.label')}
        description={t('engines.remoteControl.description')}
      />
      <SettingsFieldRow label={t('engines.remoteControl.account')} description={t('engines.remoteControl.accountInfo')}>
        <Select value={status.accountId} disabled={busy} onValueChange={(accountId) => { if (accountId) void change({ accountId }); }}>
          <SelectTrigger className={SETTINGS_SELECT_ROW_TRIGGER_CLASS} aria-label={t('engines.remoteControl.account')}>
            <SelectValue>{(selected) => {
              const account = accounts.find((entry) => entry.id === selected);
              return account ? engineAccountName(account, t('engines.accounts.ambient')) : selected;
            }}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>{engineAccountName(account, t('engines.accounts.ambient'))}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsFieldRow>
      <SettingsStackedField label={t('engines.remoteControl.folder')} description={t('engines.remoteControl.folderInfo')}>
        <form className="flex w-full min-w-0 gap-2" onSubmit={(event) => { event.preventDefault(); void change({ directory: folder.trim() || null }); }}>
          <Input value={folder} disabled={busy} dir="ltr" className="font-mono" aria-label={t('engines.remoteControl.folder')}
            placeholder={status.effectiveDirectory ?? t('engines.remoteControl.folderDefault')} onChange={(event) => setFolder(event.target.value)} />
          <Button type="submit" size="sm" variant="outline" disabled={busy || folder.trim() === savedFolder}>{t('engines.remoteControl.save')}</Button>
        </form>
      </SettingsStackedField>
      <SettingsFieldRow label={t('engines.remoteControl.status')} alignEnd={false}>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <SettingsCardPill tone={state.tone}>{t(state.label)}</SettingsCardPill>
          {status.reason ? <span className="typography-meta min-w-0 text-[var(--status-error)]">{t(REASON_LABEL[status.reason])}</span> : null}
          {signedInAs && status.enabled ? <span className="typography-meta min-w-0 break-all text-muted-foreground">{t('engines.remoteControl.signedInAs', { account: signedInAs })}</span> : null}
          {status.pid ? <span className="typography-meta font-mono text-muted-foreground">PID {status.pid}</span> : null}
        </span>
      </SettingsFieldRow>
      {status.enabled ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(restartRemoteControl)}>{t('engines.remoteControl.restart')}</Button>
          {status.reason === 'untrusted-folder' ? <Button size="sm" disabled={busy} onClick={() => void run(trustRemoteControlFolder)}>{t('engines.remoteControl.trustFolder')}</Button> : null}
          {status.environmentUrl ? <Button size="sm" variant="ghost" onClick={() => window.open(status.environmentUrl ?? '', '_blank', 'noopener')}>{t('engines.remoteControl.openInClaude')}</Button> : null}
        </div>
      ) : null}
      {error ? <p role="status" className="typography-meta text-[var(--status-error)]">{error}</p> : null}
      {status.log.length > 0 ? (
        <pre dir="ltr" className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg oc-tile-inset p-3 font-mono typography-micro text-muted-foreground">{status.log.slice(-12).join('\n')}</pre>
      ) : null}
    </SettingsSection>
  );
};

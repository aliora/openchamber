import React from 'react';
import QRCode from 'qrcode';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingsFieldRow, SettingsSection, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import {
  beginTotpSetup,
  confirmTotpSetup,
  defaultTotpStatus,
  disableTotp,
  fetchTotpStatus,
  regenerateTotpRecoveryCodes,
  TotpCredentialsError,
  type TotpSetup,
  type TotpStatus,
} from '@/lib/totp';

type Step =
  | { kind: 'idle' }
  | { kind: 'setup-password' }
  | { kind: 'setup-scan'; setup: TotpSetup; qrDataUrl: string | null }
  | { kind: 'recovery-codes'; codes: string[] }
  | { kind: 'confirm'; action: 'disable' | 'regenerate' };

const RECOVERY_CODES_FILE_NAME = 'openchamber-recovery-codes.txt';

const groupSecret = (secret: string) => secret.match(/.{1,4}/g)?.join(' ') ?? secret;

const downloadText = (fileName: string, text: string) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
};

export const TotpSettings: React.FC = () => {
  const { t } = useI18n();
  const [status, setStatus] = React.useState<TotpStatus>(defaultTotpStatus);
  const [isLoading, setIsLoading] = React.useState(true);
  const [step, setStep] = React.useState<Step>({ kind: 'idle' });
  const [password, setPassword] = React.useState('');
  const [code, setCode] = React.useState('');
  const [isBusy, setIsBusy] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState('');
  const stepEndRef = React.useRef<HTMLDivElement | null>(null);

  const refreshStatus = React.useCallback(async () => {
    setStatus(await fetchTotpStatus());
    setIsLoading(false);
  }, []);

  React.useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // The setup form opens below the fold of a long settings page; keep its inputs and any error in view.
  React.useEffect(() => {
    if (step.kind === 'idle' && !errorMessage) return;
    stepEndRef.current?.scrollIntoView({ block: 'nearest' });
  }, [errorMessage, step.kind]);

  const goTo = React.useCallback((next: Step) => {
    setPassword('');
    setCode('');
    setErrorMessage('');
    setStep(next);
  }, []);

  const run = React.useCallback(async (action: () => Promise<void>) => {
    setIsBusy(true);
    setErrorMessage('');
    try {
      await action();
    } catch (error) {
      setErrorMessage(error instanceof TotpCredentialsError
        ? t('settings.openchamber.totp.error.invalid')
        : t('settings.openchamber.totp.error.generic'));
      setCode('');
    } finally {
      setIsBusy(false);
    }
  }, [t]);

  const handleStartSetup = () => run(async () => {
    const setup = await beginTotpSetup(password);
    const qrDataUrl = await QRCode.toDataURL(setup.otpauthUrl, {
      width: 224,
      margin: 2,
      color: { dark: '#000000', light: '#ffffff' },
    }).catch(() => null);
    goTo({ kind: 'setup-scan', setup, qrDataUrl });
  });

  const handleConfirmSetup = (setup: TotpSetup) => run(async () => {
    const codes = await confirmTotpSetup(setup.setupId, code);
    await refreshStatus();
    toast.success(t('settings.openchamber.totp.toast.enabled'));
    goTo({ kind: 'recovery-codes', codes });
  });

  const handleConfirmAction = (action: 'disable' | 'regenerate') => run(async () => {
    if (action === 'disable') {
      await disableTotp(password, code);
      await refreshStatus();
      toast.success(t('settings.openchamber.totp.toast.disabled'));
      goTo({ kind: 'idle' });
      return;
    }
    const codes = await regenerateTotpRecoveryCodes(password, code);
    await refreshStatus();
    goTo({ kind: 'recovery-codes', codes });
  });

  const handleCopyCodes = async (codes: string[]) => {
    const result = await copyTextToClipboard(codes.join('\n'));
    if (result.ok) toast.success(t('settings.openchamber.totp.toast.copied'));
  };

  const submitOnEnter = (submit: () => void) => (event: React.FormEvent) => {
    event.preventDefault();
    if (!isBusy) submit();
  };

  const passwordInput = (
    <Input
      type="password"
      autoComplete="current-password"
      inputSize="compact"
      value={password}
      placeholder={t('settings.openchamber.totp.field.password')}
      aria-label={t('settings.openchamber.totp.field.password')}
      onChange={(event) => setPassword(event.target.value)}
      disabled={isBusy}
    />
  );

  const codeInput = (allowRecoveryCode: boolean) => (
    <Input
      inputMode={allowRecoveryCode ? 'text' : 'numeric'}
      autoComplete="one-time-code"
      inputSize="compact"
      maxLength={allowRecoveryCode ? 11 : 6}
      value={code}
      placeholder={t('settings.openchamber.totp.field.code')}
      aria-label={t('settings.openchamber.totp.field.code')}
      onChange={(event) => setCode(event.target.value.trim())}
      disabled={isBusy}
      className="font-mono"
    />
  );

  const cancelButton = (
    <Button type="button" variant="ghost" size="xs" onClick={() => goTo({ kind: 'idle' })} disabled={isBusy} className="!font-normal">
      {t('settings.openchamber.totp.actions.cancel')}
    </Button>
  );

  const renderStep = () => {
    switch (step.kind) {
      case 'setup-password':
        return (
          <form className="space-y-2" onSubmit={submitOnEnter(() => void handleStartSetup())}>
            <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.setup.passwordPrompt')}</p>
            <div className="flex max-w-sm items-center gap-2">
              {passwordInput}
              <Button type="submit" size="xs" disabled={!password || isBusy}>{t('settings.openchamber.totp.actions.continue')}</Button>
              {cancelButton}
            </div>
          </form>
        );
      case 'setup-scan':
        return (
          <form className="space-y-3" onSubmit={submitOnEnter(() => void handleConfirmSetup(step.setup))}>
            <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.setup.scan')}</p>
            {step.qrDataUrl && (
              <img src={step.qrDataUrl} alt={t('settings.openchamber.totp.setup.qrAlt')} className="size-48 rounded-md" />
            )}
            <div className="space-y-1">
              <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.setup.key')}</p>
              <code className="block select-all break-all font-mono typography-ui-label text-foreground">{groupSecret(step.setup.secret)}</code>
            </div>
            <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.setup.confirmCode')}</p>
            <div className="flex max-w-sm items-center gap-2">
              {codeInput(false)}
              <Button type="submit" size="xs" disabled={code.length !== 6 || isBusy}>{t('settings.openchamber.totp.actions.confirm')}</Button>
              {cancelButton}
            </div>
          </form>
        );
      case 'recovery-codes':
        return (
          <div className="space-y-3">
            <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.recovery.description')}</p>
            <ul className="grid max-w-sm grid-cols-2 gap-x-6 gap-y-1 font-mono typography-ui-label text-foreground">
              {step.codes.map((recoveryCode) => <li key={recoveryCode} className="select-all">{recoveryCode}</li>)}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="xs" onClick={() => void handleCopyCodes(step.codes)} className="!font-normal">
                {t('settings.openchamber.totp.actions.copy')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => downloadText(RECOVERY_CODES_FILE_NAME, `${step.codes.join('\n')}\n`)}
                className="!font-normal"
              >
                {t('settings.openchamber.totp.actions.download')}
              </Button>
              <Button type="button" size="xs" onClick={() => goTo({ kind: 'idle' })}>{t('settings.openchamber.totp.actions.done')}</Button>
            </div>
          </div>
        );
      case 'confirm':
        return (
          <form className="space-y-2" onSubmit={submitOnEnter(() => void handleConfirmAction(step.action))}>
            <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.confirm.description')}</p>
            <div className="flex max-w-md flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">{passwordInput}</div>
              <div className="w-32">{codeInput(true)}</div>
              <Button type="submit" size="xs" variant={step.action === 'disable' ? 'destructive' : 'default'} disabled={!password || !code || isBusy}>
                {step.action === 'disable' ? t('settings.openchamber.totp.actions.disable') : t('settings.openchamber.totp.actions.regenerate')}
              </Button>
              {cancelButton}
            </div>
          </form>
        );
      default:
        return null;
    }
  };

  const statusText = status.enabled
    ? t('settings.openchamber.totp.status.on', { count: status.recoveryCodesRemaining })
    : t('settings.openchamber.totp.status.off');

  return (
    <SettingsSection title={t('settings.openchamber.totp.title')} description={t('settings.openchamber.totp.description')}>
      <div className="space-y-3">
        {!isLoading && !status.available ? (
          <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.state.uiPasswordRequired')}</p>
        ) : (
          <SettingsFieldRow label={statusText}>
            {status.enabled ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => goTo({ kind: 'confirm', action: 'regenerate' })}
                  disabled={isLoading || isBusy || step.kind !== 'idle'}
                  className="!font-normal"
                >
                  {t('settings.openchamber.totp.actions.regenerate')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => goTo({ kind: 'confirm', action: 'disable' })}
                  disabled={isLoading || isBusy || step.kind !== 'idle'}
                  className="!font-normal text-muted-foreground hover:text-foreground"
                >
                  {t('settings.openchamber.totp.actions.disable')}
                </Button>
              </>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => goTo({ kind: 'setup-password' })}
                disabled={isLoading || isBusy || step.kind !== 'idle'}
                className="!font-normal"
              >
                {t('settings.openchamber.totp.actions.enable')}
              </Button>
            )}
          </SettingsFieldRow>
        )}

        {renderStep()}

        {status.enabled && step.kind === 'idle' && (
          <p className={SETTINGS_HELPER_CLASS}>{t('settings.openchamber.totp.note.devices')}</p>
        )}

        {errorMessage && (
          <p role="alert" className="typography-meta text-[var(--status-error)]">{errorMessage}</p>
        )}
        <div ref={stepEndRef} aria-hidden />
      </div>
    </SettingsSection>
  );
};

import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { HostMark } from '@/components/ui/HostMark';
import { LogoChoiceGrid } from '@/components/ui/LogoChoiceGrid';
import { formatHostLabel, saveSharedHostLabel, useHostAppearanceMigration, useHostLabelFormatter } from '@/components/session/sidebar/hosts/useHostSessionActions';
import { useHostLogo } from '@/hooks/useHostLogo';
import type { PairingConnectionPayload } from '@/lib/connectionPayload';
import { HOST_LOGO_CHOICES } from '@/lib/engineAppearance';
import { useHostsStore } from '@/lib/hosts/hosts-store';
import { useI18n } from '@/lib/i18n';
import { isRelayModeActive } from '@/lib/relay/runtime-tunnel';
import { getRuntimeApiBaseUrl } from '@/lib/runtime-switch';
import { cn } from '@/lib/utils';
import { useWaitingBlink } from '@/hooks/useDurationTicker';

import { connectionView } from '@/components/session/sidebar/hosts/hostConnectionView';
import { createAddressDraft, moveListItem, type AddressDraft } from '@/components/sections/remote-instances/hostListEdits';
import { useHostConnection } from '@/lib/hosts/runtime/useHostConnection';

import { connectionDisplayUrl, isActiveRuntimeConnection, secureTokenKeyOf, useMobileConnection, type MobileSavedConnection } from './mobileConnections';
import { useDebugPanelLongPress } from './mobileConnectionDebug';
import { MobileConnectionDebugPanel } from './MobileConnectionDebugPanel';
import { isQrScanSupported, parsePairingLink, scanConnectionQr } from './mobileQrScan';
import { mobileConnectionInputClass, mobileInputKeyboardProps } from './mobileConnectionUi';
import { MobileQrConnectionLoading, MobileQrScannerOverlay } from './MobileQrScannerOverlay';

const isRelayOnlyConnection = (connection: { candidates: ReadonlyArray<{ kind: string }> }): boolean =>
  !connection.candidates.some((c) => c.kind === 'direct');

// The address the live direct transport settled on, so a switch to a
// failover address shows.
const connectedDirectHost = (): string => {
  try {
    return new URL(getRuntimeApiBaseUrl()).host;
  } catch {
    return '';
  }
};
const connectionServerId = (connection: MobileSavedConnection): string | null => {
  if (connection.serverId) return connection.serverId;
  const relay = connection.candidates.find((c): c is Extract<typeof c, { kind: 'relay' }> => c.kind === 'relay');
  return relay?.relay.serverId ?? null;
};

const MobileInstanceRow: React.FC<{
  connection: MobileSavedConnection;
  confirming: boolean;
  connecting: boolean;
  busy: boolean;
  onConnect: () => void;
  onEdit: () => void;
  onToggleDelete: () => void;
  onConfirmDelete: () => void;
}> = ({ connection, confirming, connecting, busy, onConnect, onEdit, onToggleDelete, onConfirmDelete }) => {
  const { t } = useI18n();
  const formatLabel = useHostLabelFormatter();
  const storeServerId = useHostsStore((state) => state.serverIdByHostId.get(connection.id) ?? null);
  const serverId = connectionServerId(connection) || storeServerId;
  const isActive = isActiveRuntimeConnection(connection);
  const runtime = useHostConnection(secureTokenKeyOf(connection));
  const view = runtime ? connectionView(runtime) : null;
  const canConnect = !isActive && runtime?.state !== 'live';
  const address = isRelayOnlyConnection(connection) ? t('mobile.connect.relay.badge') : connectionDisplayUrl(connection);
  const displayLabel = formatLabel({ id: connection.id, label: connection.label, displayUrl: address, serverId });
  const markHost = React.useMemo(
    () => ({ id: connection.id, label: connection.label || displayLabel, serverId }),
    [connection.id, connection.label, displayLabel, serverId],
  );
  const statusText = connecting
    ? t('mobile.connect.connecting')
    : isActive && runtime?.state === 'live'
      ? (isRelayModeActive() ? t('mobile.instances.status.connectedRelay') : `${connectedDirectHost()} · ${t('mobile.instances.status.connectedDirect')}`)
      : view && runtime?.state !== 'live' ? t(view.labelKey) : address;
  return (
    <div
      className={cn(
        'flex items-center border-b border-border/70 transition-colors last:border-b-0',
        confirming && 'bg-[color-mix(in_srgb,var(--destructive)_8%,transparent)]',
      )}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-3 px-3.5 py-3 text-start transition-colors active:bg-interactive-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
        onClick={() => {
          if (canConnect) onConnect();
        }}
        disabled={(busy && !connecting) || confirming}
      >
        <span className="relative flex size-9 shrink-0 items-center justify-center rounded-[12px] bg-interactive-hover text-foreground">
          <HostMark host={markHost} defaultIcon="server" className="size-[18px]" />
          {view ? (
            <span className={cn('absolute -inset-e-0.5 -top-0.5 size-2.5 rounded-full border-2 border-[var(--surface-elevated)]', view.dotClass)} aria-hidden />
          ) : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate typography-ui-label text-foreground">{displayLabel}</span>
          <span className={cn(
            'block truncate typography-small',
            runtime?.state === 'live' && !connecting ? 'text-[var(--status-success)]' : 'text-muted-foreground',
          )}>
            {statusText}
          </span>
        </span>
        {connecting ? <Icon name="loader-4" className="size-5 shrink-0 animate-spin text-muted-foreground" /> : null}
      </button>
      <div className="flex items-center gap-0.5 pe-2">
        {confirming ? (
          <button
            type="button"
            aria-label={t('mobile.instances.confirmDeleteAria', { label: connection.label })}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-destructive px-3 text-destructive-foreground transition-opacity active:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
            onClick={onConfirmDelete}
            style={{ touchAction: 'manipulation' }}
          >
            <Icon name="delete-bin" className="size-[18px]" />
            <span className="typography-ui-label">{t('mobile.instances.delete')}</span>
          </button>
        ) : (
          <button
            type="button"
            aria-label={t('mobile.instances.edit')}
            className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors active:bg-interactive-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onEdit}
            style={{ touchAction: 'manipulation' }}
          >
            <Icon name="edit" className="size-[18px]" />
          </button>
        )}
        <button
          type="button"
          aria-label={confirming
            ? t('mobile.instances.cancelDeleteAria', { label: connection.label })
            : t('mobile.instances.deleteAria', { label: connection.label })}
          className="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors active:bg-interactive-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={onToggleDelete}
          style={{ touchAction: 'manipulation' }}
        >
          <Icon name={confirming ? 'close' : 'delete-bin'} className="size-[18px]" />
        </button>
      </div>
    </div>
  );
};

export const MobileInstancesSurface: React.FC<{
  onConnect: () => void;
  onActiveConnectionDeleted: () => void;
}> = ({ onActiveConnectionDeleted, onConnect }) => {
  const { t } = useI18n();
  const conn = useMobileConnection(onConnect);
  const {
    connections, isBusy, isPasswordBusy, error, pendingConnection, totpRequired,
    connect, submitPassword, cancelPassword, saveConnection, removeConnection, setError,
  } = conn;
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const editingConnection = editingId ? connections.find((connection) => connection.id === editingId) ?? null : null;
  // A relay-only connection has no address or typed token to edit; only its name.
  const editingRelayOnly = editingConnection ? isRelayOnlyConnection(editingConnection) : false;
  const editingMarkHost = React.useMemo(
    () => (editingConnection ? { id: editingConnection.id, label: editingConnection.label, serverId: connectionServerId(editingConnection) } : null),
    [editingConnection],
  );
  const { logo: editingLogo, setLogo: setEditingLogo } = useHostLogo(editingMarkHost);
  useHostAppearanceMigration(
    React.useMemo(
      () => connections.map((connection) => ({
        id: connection.id,
        label: connection.label,
        displayUrl: connectionDisplayUrl(connection),
        serverId: connectionServerId(connection),
      })),
      [connections],
    ),
  );
  const [confirmingDeleteId, setConfirmingDeleteId] = React.useState<string | null>(null);
  const [url, setUrl] = React.useState('');
  const [label, setLabel] = React.useState('');
  const [clientToken, setClientToken] = React.useState('');
  const [failovers, setFailovers] = React.useState<AddressDraft[]>([]);
  const [password, setPassword] = React.useState('');
  const [totpCode, setTotpCode] = React.useState('');
  const [isScanning, setIsScanning] = React.useState(false);
  const scanBlink = useWaitingBlink(isScanning);
  const [isCompletingScan, setIsCompletingScan] = React.useState(false);
  const scanAbortRef = React.useRef<AbortController | null>(null);
  const qrScanSupported = React.useMemo(() => isQrScanSupported(), []);
  // The manual add/edit form is hidden until asked for — the sheet leads with
  // the list of instances (with live status), not a wall of inputs.
  const [formOpen, setFormOpen] = React.useState(false);
  // Which row is being connected to, for the per-row spinner.
  const [connectingId, setConnectingId] = React.useState<string | null>(null);
  // Hidden diagnostics: long-press a connection row to open the connection
  // event log (the long-press swallows the row's normal connect tap).
  const [debugOpen, setDebugOpen] = React.useState(false);
  const debugLongPress = useDebugPanelLongPress(React.useCallback(() => setDebugOpen(true), []));

  // Populate/clear the form imperatively (on edit tap / cancel / save) rather than via
  // an effect keyed on the derived connection object. With an effect, any churn of the
  // connections list re-fires it and overwrites what the user is typing — the keyboard
  // "resets" mid-edit. Imperative population is immune to that.
  const resetForm = React.useCallback(() => {
    setEditingId(null);
    setUrl('');
    setLabel('');
    setClientToken('');
    setFailovers([]);
    setError(null);
    setFormOpen(false);
  }, [setError]);

  const redeemPairingLink = React.useCallback(async (pairing: PairingConnectionPayload) => {
    setIsCompletingScan(true);
    try {
      await conn.redeemPairingConnection(pairing);
    } finally {
      setIsCompletingScan(false);
    }
  }, [conn]);

  const handleUrlChange = React.useCallback((value: string) => {
    const pairing = parsePairingLink(value);
    if (pairing) {
      void redeemPairingLink(pairing);
      return;
    }
    setUrl(value);
  }, [redeemPairingLink]);

  const saveInstance = React.useCallback((event: React.FormEvent) => {
    event.preventDefault();
    const pairing = parsePairingLink(url);
    if (pairing) {
      void redeemPairingLink(pairing);
      return;
    }
    if (/^openchamber:\/\//i.test(url.trim())) {
      setError(t('mobile.connect.error.invalidPairingLink'));
      return;
    }
    // The id is what makes this an EDIT: saveConnection uses it to preserve the
    // existing relay/https candidates (and the Keychain token they key) instead
    // of rebuilding the instance from the single URL field.
    const failoverUrls = failovers.map((draft) => draft.url);
    if (editingConnection) {
      saveSharedHostLabel(
        { id: editingConnection.id, label: editingConnection.label, serverId: connectionServerId(editingConnection) },
        label,
      );
    }
    void saveConnection({ id: editingId ?? undefined, url, label, clientToken, failoverUrls }).then((saved) => {
      if (saved) resetForm();
    });
  }, [clientToken, editingConnection, editingId, failovers, label, redeemPairingLink, resetForm, saveConnection, setError, t, url]);

  // Scan a pairing QR into the add/edit form fields (does not change edit mode, so
  // the form-reset effect doesn't wipe the scanned values). The user reviews + saves.
  const handleScanInstance = React.useCallback(async () => {
    if (scanAbortRef.current) return;
    setError(null);
    setIsScanning(true);
    const controller = new AbortController();
    scanAbortRef.current = controller;
    try {
      const result = await scanConnectionQr({ signal: controller.signal });
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
        setIsScanning(false);
      }
      switch (result.status) {
        case 'ok':
          // Legacy token QR: prefill the manual form for review before saving.
          setUrl(result.url);
          if (result.label) setLabel(result.label);
          if (result.clientToken) setClientToken(result.clientToken);
          setFormOpen(true);
          break;
        case 'pairing':
          setIsCompletingScan(true);
          await conn.redeemPairingConnection(result.pairing);
          break;
        case 'permission-denied':
          setError(t('mobile.connect.scan.permissionDenied'));
          break;
        case 'invalid':
          setError(t('mobile.connect.scan.invalid'));
          break;
        case 'unsupported':
          setError(t('mobile.connect.scan.unsupported'));
          break;
        case 'failed':
          setError(t('mobile.connect.scan.failed'));
          break;
        case 'cancelled':
        default:
          break;
      }
    } finally {
      setIsCompletingScan(false);
      if (scanAbortRef.current === controller) {
        scanAbortRef.current = null;
        setIsScanning(false);
      }
    }
  }, [conn, setError, t]);

  React.useEffect(() => () => scanAbortRef.current?.abort(), []);

  const handlePasswordSubmit = React.useCallback((event: React.FormEvent) => {
    event.preventDefault();
    void submitPassword(password, totpCode);
  }, [password, submitPassword, totpCode]);

  const cancelPasswordPrompt = React.useCallback(() => {
    setPassword('');
    setTotpCode('');
    cancelPassword();
  }, [cancelPassword]);

  // Two-step delete (mirrors the session sheet): the trash icon arms the row, a
  // second tap on the destructive button confirms, the X disarms. No hover relied on.
  const toggleConfirmDelete = React.useCallback((id: string) => {
    setConfirmingDeleteId((current) => (current === id ? null : id));
  }, []);

  const confirmDelete = React.useCallback((id: string) => {
    setConfirmingDeleteId(null);
    if (editingId === id) resetForm();
    // Removing the ACTIVE instance — or the LAST one — must drop the user back
    // to the connect screen instead of leaving them in a stale, unbacked UI.
    const wasLast = connections.length === 1;
    void removeConnection(id).then((removed) => {
      if (!removed) return;
      if (wasLast || isActiveRuntimeConnection(removed)) {
        onActiveConnectionDeleted();
      }
    });
  }, [connections.length, editingId, onActiveConnectionDeleted, removeConnection, resetForm]);

  const inputClass = mobileConnectionInputClass;

  if (pendingConnection) {
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <form className="flex-1 overflow-y-auto px-5 py-4" onSubmit={handlePasswordSubmit}>
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3 rounded-[18px] border border-border/70 bg-surface-elevated px-3.5 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-[12px] bg-interactive-hover text-foreground">
                <Icon name="lock" className="size-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="truncate typography-ui-label text-foreground">{pendingConnection.label}</p>
                <p className="truncate typography-small text-muted-foreground">
                  {pendingConnection.candidates.some((c) => c.kind === 'direct') ? connectionDisplayUrl(pendingConnection) : t('mobile.connect.relay.badge')}
                </p>
              </div>
            </div>
            <input
              {...mobileInputKeyboardProps}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={t('mobile.connect.password.placeholder')}
              aria-label={t('mobile.connect.password.label')}
              type="password"
              autoFocus
              className={inputClass}
            />
            {totpRequired ? (
              <>
                <p className="px-1 typography-small text-muted-foreground">{t('sessionAuth.totp.description')}</p>
                <input
                  {...mobileInputKeyboardProps}
                  value={totpCode}
                  onChange={(event) => setTotpCode(event.target.value)}
                  aria-label={t('sessionAuth.totp.codeAria')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  className={inputClass}
                />
              </>
            ) : null}
            {error ? <p className="px-1 typography-small text-[var(--status-error)]">{error}</p> : null}
            <Button type="submit" size="lg" className="mt-1 h-12 w-full" disabled={isPasswordBusy || !password.trim() || (totpRequired && !totpCode.trim())}>
              {isPasswordBusy ? t('mobile.connect.connecting') : t('mobile.connect.unlockButton')}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="w-full" onClick={cancelPasswordPrompt}>
              {t('mobile.connect.cancelPassword')}
            </Button>
          </div>
        </form>
      </div>
    );
  }

  return (
    <>
    {isScanning ? <MobileQrScannerOverlay onCancel={() => scanAbortRef.current?.abort()} /> : null}
    {isCompletingScan ? <MobileQrConnectionLoading /> : null}
    {debugOpen ? <MobileConnectionDebugPanel onClose={() => setDebugOpen(false)} /> : null}
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto px-5 py-4">
        <div className="space-y-6">
          {connections.length > 0 ? (
            <div {...debugLongPress} className="overflow-hidden rounded-[18px] border border-border/70 bg-surface-elevated">
              {connections.map((connection) => (
                <MobileInstanceRow
                  key={connection.id}
                  connection={connection}
                  confirming={confirmingDeleteId === connection.id}
                  connecting={connectingId === connection.id}
                  busy={isBusy}
                  onConnect={() => {
                    setConnectingId(connection.id);
                    void connect({ id: connection.id, candidates: connection.candidates, clientToken: connection.clientToken, label: connection.label })
                      .finally(() => setConnectingId(null));
                  }}
                  onEdit={() => {
                    setEditingId(connection.id);
                    const serverId = connectionServerId(connection);
                    const displayUrl = isRelayOnlyConnection(connection) ? '' : connectionDisplayUrl(connection);
                    setUrl(displayUrl);
                    setLabel(formatHostLabel({ id: connection.id, label: connection.label, displayUrl, serverId }, t));
                    setClientToken(connection.clientToken || '');
                    setFailovers((connection.failoverUrls ?? []).map((failoverUrl) => createAddressDraft(failoverUrl)));
                    setError(null);
                  }}
                  onToggleDelete={() => toggleConfirmDelete(connection.id)}
                  onConfirmDelete={() => confirmDelete(connection.id)}
                />
              ))}
            </div>
          ) : (
            <p {...debugLongPress} className="rounded-[18px] border border-dashed border-border/70 px-4 py-6 text-center typography-small text-muted-foreground">
              {t('mobile.connect.saved.empty')}
            </p>
          )}

          {/* Add actions: QR pairing is the primary path; the manual form stays
              hidden until asked for (or until a row's edit button opens it). */}
          {!formOpen && !editingConnection ? (
            <div className="space-y-2">
              {qrScanSupported ? (
                <Button
                  type="button"
                  size="lg"
                  className="h-12 w-full"
                  onClick={() => void handleScanInstance()}
                  disabled={isScanning}
                >
                  <Icon name="scan-2" className={cn('size-[18px]', scanBlink)} />
                  {t('mobile.connect.scanQr')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant={qrScanSupported ? 'ghost' : 'outline'}
                size="lg"
                className="h-12 w-full"
                onClick={() => { setError(null); setFormOpen(true); }}
              >
                <Icon name="add" className="size-[18px]" />
                {t('mobile.instances.addManual')}
              </Button>
              {error ? <p className="px-1 text-center typography-small text-[var(--status-error)]">{error}</p> : null}
            </div>
          ) : (
            <form className="space-y-3" onSubmit={saveInstance}>
              <div className="flex h-8 items-center justify-between gap-3 px-1">
                <h3 className="typography-ui-label text-foreground">
                  {editingConnection ? t('mobile.instances.editTitle') : t('mobile.instances.addTitle')}
                </h3>
                <Button type="button" variant="ghost" size="xs" onClick={resetForm}>
                  {t('mobile.instances.cancelEdit')}
                </Button>
              </div>
              {editingRelayOnly ? null : (
              <label className="block space-y-1.5">
                <span className="block px-1 typography-ui-label text-foreground">{t('mobile.connect.url.label')}</span>
                <input
                  {...mobileInputKeyboardProps}
                  value={url}
                  onChange={(event) => handleUrlChange(event.target.value)}
                  placeholder={t('mobile.connect.url.placeholder')}
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  className={inputClass}
                />
              </label>
              )}
              {editingRelayOnly ? null : (
              <div className="space-y-1.5">
                <span className="block px-1 typography-ui-label text-foreground">{t('settings.remoteInstances.direct.failover.title')}</span>
                {failovers.map((draft, index) => (
                  <div key={draft.id} className="flex items-center gap-1">
                    <input
                      {...mobileInputKeyboardProps}
                      data-failover-address
                      value={draft.url}
                      onChange={(event) => setFailovers((drafts) => drafts.map((item) => item.id === draft.id ? { ...item, url: event.target.value } : item))}
                      placeholder={t('settings.remoteInstances.direct.failover.field.placeholder')}
                      type="text"
                      inputMode="url"
                      autoCapitalize="none"
                      className={cn(inputClass, 'min-w-0 flex-1')}
                    />
                    <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0" aria-label={t('settings.remoteInstances.direct.failover.moveUpAria')} disabled={index === 0} onClick={() => setFailovers((drafts) => moveListItem(drafts, index, -1))}>
                      <Icon name="arrow-up-s" className="size-5" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0" aria-label={t('settings.remoteInstances.direct.failover.moveDownAria')} disabled={index === failovers.length - 1} onClick={() => setFailovers((drafts) => moveListItem(drafts, index, 1))}>
                      <Icon name="arrow-down-s" className="size-5" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0 text-muted-foreground" aria-label={t('settings.remoteInstances.direct.failover.removeAria')} onClick={() => setFailovers((drafts) => drafts.filter((item) => item.id !== draft.id))}>
                      <Icon name="close" className="size-5" />
                    </Button>
                  </div>
                ))}
                <Button type="button" variant="ghost" size="sm" onClick={() => setFailovers((drafts) => [...drafts, createAddressDraft()])}>
                  <Icon name="add" className="size-4" />
                  {t('settings.remoteInstances.direct.failover.actions.add')}
                </Button>
                <p className="px-1 typography-micro text-muted-foreground">{t('settings.remoteInstances.direct.failover.description')}</p>
              </div>
              )}
              <label className="block space-y-1.5">
                <span className="block px-1 typography-ui-label text-foreground">{t('mobile.instances.label.label')}</span>
                <input
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder={t('mobile.instances.label.placeholder')}
                  autoComplete="off"
                  autoCapitalize="words"
                  autoCorrect="off"
                  spellCheck={false}
                  className={inputClass}
                />
              </label>
              {editingConnection ? (
                <div className="space-y-1.5">
                  <span className="block px-1 typography-ui-label text-foreground">{t('hosts.settings.actions.logo')}</span>
                  <LogoChoiceGrid
                    choices={HOST_LOGO_CHOICES}
                    selected={editingLogo}
                    name={label || editingConnection.label}
                    ariaLabel={t('hosts.settings.actions.logo')}
                    defaultLabel={t('hosts.settings.logo.default')}
                    renderDefault={() => <Icon name="server" className="size-4 text-muted-foreground" />}
                    onSelect={setEditingLogo}
                  />
                </div>
              ) : null}
              {editingRelayOnly ? null : (
              <label className="block space-y-1.5">
                <span className="block px-1 typography-ui-label text-foreground">{t('mobile.connect.token.label')}</span>
                <input
                  {...mobileInputKeyboardProps}
                  value={clientToken}
                  onChange={(event) => setClientToken(event.target.value)}
                  placeholder={t('mobile.connect.token.placeholder')}
                  autoCapitalize="none"
                  className={inputClass}
                />
                <p className="px-1 typography-micro text-muted-foreground">{t('mobile.connect.token.hint')}</p>
              </label>
              )}
              {error ? <p className="px-1 typography-small text-[var(--status-error)]">{error}</p> : null}
              <Button type="submit" size="lg" className="mt-1 h-12 w-full">
                {editingConnection ? t('mobile.instances.saveEdit') : t('mobile.instances.saveNew')}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
    </>
  );
};

import React from 'react';

import { SettingsCheckboxRow, SettingsChipGroup, SettingsFieldRow, SettingsSection, SettingsStackedField } from '@/components/sections/shared/SettingsSection';
import type { EngineSnapshot } from '@/components/setup-wizard/engineSetupModel';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { engineAccountName, fetchEngineAccounts, subscribeEngineAccountChanges, type EngineAccount } from '@/lib/engineAccounts';
import { useI18n } from '@/lib/i18n';
import {
  DEFAULT_LIMIT_FALLBACK,
  LIMIT_FALLBACK_ENGINES,
  limitFallbackEntryKey,
  moveLimitFallbackEntry,
  limitFallbackSettingsSchema,
  type LimitFallbackEngine,
  type LimitFallbackEntry,
  type LimitFallbackSettings,
} from '@/lib/limitFallback';
import { loadDesktopSettings, updateDesktopSettings } from '@/lib/persistence';
import { useScopedHostRuntime } from './engineHost';

type ModelChoice = { id: string; name?: string };

// Radix Select refuses an empty value, so "no model of its own" has a name.
const SAME_MODEL = '__same__';

type AccountChoice = { engine: LimitFallbackEngine; account: EngineAccount };

const useAllAccounts = (): AccountChoice[] => {
  const host = useScopedHostRuntime();
  const [choices, setChoices] = React.useState<AccountChoice[]>([]);
  const [revision, setRevision] = React.useState(0);
  React.useEffect(() => host.run(() => subscribeEngineAccountChanges(() => setRevision((value) => value + 1))), [host]);
  React.useEffect(() => {
    let disposed = false;
    void Promise.all(LIMIT_FALLBACK_ENGINES.map((engine) => host.run(() => fetchEngineAccounts(engine)).then(
      (listed) => (listed.supported ? listed.data.map((account) => ({ engine, account })) : []),
      () => [],
    ))).then((lists) => {
      if (!disposed) setChoices(lists.flat());
    });
    return () => { disposed = true; };
  }, [host, revision]);
  return choices;
};

/**
 * Settings → Engines → When a limit is reached: the order a session moves
 * through when a usage limit stops it, saved as `limitFallback` on the host
 * the page shows. The server does the switching (`lib/engine/limit-fallback.js`).
 */
export const LimitFallbackSection: React.FC<{ snapshots: readonly EngineSnapshot[]; modelsByProvider: ReadonlyMap<string, readonly ModelChoice[]> }> = ({ snapshots, modelsByProvider }) => {
  const { t } = useI18n();
  const host = useScopedHostRuntime();
  const accounts = useAllAccounts();
  const [settings, setSettings] = React.useState<LimitFallbackSettings>(DEFAULT_LIMIT_FALLBACK);
  const [loaded, setLoaded] = React.useState(false);
  const [adding, setAdding] = React.useState('');

  React.useEffect(() => {
    let disposed = false;
    void host.run(() => loadDesktopSettings()).then((data) => {
      if (disposed) return;
      setSettings(limitFallbackSettingsSchema.safeParse(data?.limitFallback ?? {}).data ?? DEFAULT_LIMIT_FALLBACK);
      setLoaded(true);
    }, () => { if (!disposed) setLoaded(true); });
    return () => { disposed = true; };
  }, [host]);

  const save = (patch: Partial<LimitFallbackSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    void host.run(() => updateDesktopSettings({ limitFallback: next }));
  };

  const engineName = (engine: string) => snapshots.find((snapshot) => snapshot.status.engine === engine)?.status.displayName ?? engine;
  const providerOf = (engine: string) => snapshots.find((snapshot) => snapshot.status.engine === engine)?.status.providerID;
  const accountLabel = (entry: Pick<LimitFallbackEntry, 'engine' | 'accountId'>) => {
    const found = accounts.find((choice) => choice.engine === entry.engine && choice.account.id === entry.accountId);
    return found ? engineAccountName(found.account, t('engines.accounts.ambient')) : entry.accountId;
  };
  const modelLabel = (modelId: string | undefined, models: readonly ModelChoice[]) => {
    if (!modelId) return t('engines.limitFallback.modelSame');
    const found = models.find((model) => model.id === modelId);
    return found?.name || modelId;
  };
  const listed = new Set(settings.order.map(limitFallbackEntryKey));
  const addable = accounts.filter((choice) => !listed.has(limitFallbackEntryKey({ engine: choice.engine, accountId: choice.account.id })));

  const setEntry = (index: number, entry: LimitFallbackEntry) => save({ order: settings.order.map((current, position) => (position === index ? entry : current)) });

  if (!loaded) return null;

  return (
    <SettingsSection title={t('engines.limitFallback.title')} description={t('engines.limitFallback.description')} className="mt-8" settingsItem="providers.limit-fallback">
      <SettingsCheckboxRow
        checked={settings.enabled}
        onChange={(enabled) => save({ enabled })}
        label={t('engines.limitFallback.enabled')}
        description={t('engines.limitFallback.enabledInfo')}
      />
      <SettingsStackedField label={t('engines.limitFallback.order')} info={t('engines.limitFallback.orderInfo')} controlClassName="flex-col items-stretch">
        <ol className="flex flex-col gap-2" aria-label={t('engines.limitFallback.order')}>
          {settings.order.map((entry, index) => {
            const models = modelsByProvider.get(providerOf(entry.engine) ?? '') ?? [];
            return (
              <li key={limitFallbackEntryKey(entry)} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-[var(--surface-muted)] px-3 py-2">
                <span className="w-5 shrink-0 tabular-nums typography-meta text-muted-foreground">{index + 1}.</span>
                <span dir="auto" className="min-w-0 flex-1 basis-40 truncate typography-ui-label text-foreground">
                  {engineName(entry.engine)} · {accountLabel(entry)}
                </span>
                <Select
                  value={entry.model ?? SAME_MODEL}
                  onValueChange={(value) => setEntry(index, { ...entry, model: value === SAME_MODEL ? undefined : value })}
                >
                  <SelectTrigger className="w-44 max-w-full" aria-label={t('engines.limitFallback.model')}>
                    <SelectValue>{modelLabel(entry.model, models)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SAME_MODEL}>{t('engines.limitFallback.modelSame')}</SelectItem>
                    {models.map((model) => <SelectItem key={model.id} value={model.id}>{model.name || model.id}</SelectItem>)}
                  </SelectContent>
                </Select>
                <div className="flex shrink-0 items-center gap-1">
                  <Button size="xs" variant="ghost" disabled={index === 0} aria-label={t('engines.limitFallback.moveUp')} onClick={() => save({ order: moveLimitFallbackEntry(settings.order, index, -1) })}>
                    <Icon name="arrow-up-s" className="size-4" />
                  </Button>
                  <Button size="xs" variant="ghost" disabled={index === settings.order.length - 1} aria-label={t('engines.limitFallback.moveDown')} onClick={() => save({ order: moveLimitFallbackEntry(settings.order, index, 1) })}>
                    <Icon name="arrow-down-s" className="size-4" />
                  </Button>
                  <Button size="xs" variant="ghost" aria-label={t('engines.limitFallback.remove')} onClick={() => save({ order: settings.order.filter((_, position) => position !== index) })}>
                    <Icon name="close" className="size-4" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        {settings.order.length === 0 ? <p className="typography-meta text-muted-foreground">{t('engines.limitFallback.empty')}</p> : null}
        {addable.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Select value={adding} onValueChange={setAdding}>
              <SelectTrigger className="w-64 max-w-full" aria-label={t('engines.limitFallback.addLabel')}>
                <SelectValue placeholder={t('engines.limitFallback.addLabel')} />
              </SelectTrigger>
              <SelectContent>
                {addable.map((choice) => {
                  const key = limitFallbackEntryKey({ engine: choice.engine, accountId: choice.account.id });
                  return <SelectItem key={key} value={key}>{engineName(choice.engine)} · {engineAccountName(choice.account, t('engines.accounts.ambient'))}</SelectItem>;
                })}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              disabled={!adding}
              onClick={() => {
                const choice = addable.find((candidate) => limitFallbackEntryKey({ engine: candidate.engine, accountId: candidate.account.id }) === adding);
                if (!choice) return;
                save({ order: [...settings.order, { engine: choice.engine, accountId: choice.account.id }] });
                setAdding('');
              }}
            >
              {t('engines.limitFallback.add')}
            </Button>
          </div>
        ) : null}
      </SettingsStackedField>
      <SettingsFieldRow label={t('engines.limitFallback.scope')} info={t('engines.limitFallback.scopeInfo')}>
        <SettingsChipGroup
          value={settings.scope}
          onChange={(scope) => save({ scope })}
          aria-label={t('engines.limitFallback.scope')}
          options={[
            { value: 'all', label: t('engines.limitFallback.scopeAll') },
            { value: 'vega', label: t('engines.limitFallback.scopeVega') },
          ]}
        />
      </SettingsFieldRow>
      <SettingsCheckboxRow
        checked={settings.returnOnReset}
        onChange={(returnOnReset) => save({ returnOnReset })}
        label={t('engines.limitFallback.returnOnReset')}
        description={t('engines.limitFallback.returnOnResetInfo')}
      />
      <SettingsCheckboxRow
        checked={settings.notify}
        onChange={(notify) => save({ notify })}
        label={t('engines.limitFallback.notify')}
        description={t('engines.limitFallback.notifyInfo')}
      />
      <p className="typography-meta text-muted-foreground">{t('engines.limitFallback.safety')}</p>
    </SettingsSection>
  );
};

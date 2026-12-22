import React from 'react';
import { ClassificationProvidersPage } from '@/components/sections/classification/ClassificationProvidersPage';
import { SettingsBackButton } from '@/components/sections/shared/SettingsCards';
import type { EngineId } from '@/components/setup-wizard/engineSetupModel';
import { useEngineSetupPolling, useEngineSetupStore } from '@/components/setup-wizard/useEngineSetupStore';
import { useHostOptions } from '@/components/sections/shared/useHostOptions';
import { useSettingsDirectory } from '@/hooks/useSettingsDirectory';
import { HostScopeContext } from '@/lib/hosts/runtime/HostScope';
import { useFocusedHostId } from '@/lib/hosts/runtime/useFocusedHostId';
import { useI18n } from '@/lib/i18n';
import { selectProvidersForDirectory, useConfigStore } from '@/stores/useConfigStore';
import { useEnterpriseMode } from '@/stores/useEnterprisePolicyStore';
import { useUIStore } from '@/stores/useUIStore';
import { EngineDetail } from './EngineDetail';
import { EngineHostPicker } from './EngineHostPicker';
import { EnginesGrid } from './EnginesGrid';
import { LimitFallbackSection } from './LimitFallbackSection';

type PageView = { kind: 'grid' } | { kind: 'classification' } | { kind: 'engine'; engine: EngineId } | { kind: 'provider'; providerId: string };

export const ProvidersPage: React.FC = () => {
  const hosts = useHostOptions();
  const focusedId = useFocusedHostId();
  const [pickedId, setPickedId] = React.useState(focusedId);
  const hostId = hosts.some((host) => host.id === pickedId) ? pickedId : focusedId;
  return (
    <HostScopeContext.Provider value={hostId}>
      <EnginesOnHost key={hostId} hostPicker={<EngineHostPicker hosts={hosts} value={hostId} onChange={setPickedId} />} />
    </HostScopeContext.Provider>
  );
};

const EnginesOnHost: React.FC<{ hostPicker: React.ReactNode }> = ({ hostPicker }) => {
  const { t } = useI18n();
  const settingsDirectory = useSettingsDirectory();
  const providers = useConfigStore((state) => selectProvidersForDirectory(state, settingsDirectory));
  const loadProviders = useConfigStore((state) => state.loadProviders);
  const classificationRequested = useUIStore((state) => state.settingsProvidersClassificationRequested);
  const setClassificationRequested = useUIStore((state) => state.setSettingsProvidersClassificationRequested);
  const openRequested = useUIStore((state) => state.settingsProvidersOpenRequested);
  const setOpenRequested = useUIStore((state) => state.setSettingsProvidersOpenRequested);
  const snapshots = useEngineSetupStore((state) => state.snapshots);
  const error = useEngineSetupStore((state) => state.error);
  const refresh = useEngineSetupStore((state) => state.refresh);
  const enterpriseMode = useEnterpriseMode();
  const [view, setView] = React.useState<PageView>(() => (
    classificationRequested ? { kind: 'classification' } : openRequested ? { kind: 'provider', providerId: openRequested } : { kind: 'grid' }
  ));
  useEngineSetupPolling(true);

  React.useEffect(() => {
    void loadProviders({ directory: settingsDirectory, source: 'settings:providers' });
  }, [loadProviders, settingsDirectory]);

  React.useEffect(() => {
    if (!classificationRequested) return;
    setView({ kind: 'classification' });
    setClassificationRequested(false);
  }, [classificationRequested, setClassificationRequested]);

  React.useEffect(() => {
    if (!openRequested) return;
    setView({ kind: 'provider', providerId: openRequested });
    setOpenRequested(null);
  }, [openRequested, setOpenRequested]);

  const all = [...snapshots.values()];
  const modelCounts = new Map(providers.map((provider) => [provider.id, provider.models.length]));
  const modelsByProvider = new Map(providers.map((provider) => [provider.id, provider.models]));
  const backToGrid = () => setView({ kind: 'grid' });

  if (view.kind === 'classification') {
    return (
      <ClassificationProvidersPage
        titleLeading={<SettingsBackButton label={t('engines.page.back')} onClick={backToGrid} />}
        onOpenProvider={(providerId) => setView({ kind: 'provider', providerId })}
      />
    );
  }

  const selected = view.kind === 'engine'
    ? snapshots.get(view.engine)
    : view.kind === 'provider' ? all.find((snapshot) => snapshot.status.providerID === view.providerId) : undefined;

  if (selected) {
    return (
      <EngineDetail
        snapshot={selected}
        provider={providers.find((provider) => provider.id === selected.status.providerID)}
        enterpriseMode={enterpriseMode}
        hostPicker={hostPicker}
        onBack={backToGrid}
      />
    );
  }

  return (
    <EnginesGrid
      snapshots={all}
      modelCounts={modelCounts}
      error={error}
      hostPicker={hostPicker}
      onSelect={(snapshot) => setView({ kind: 'engine', engine: snapshot.status.engine })}
      onRefresh={() => void refresh()}
      footer={<LimitFallbackSection snapshots={all} modelsByProvider={modelsByProvider} />}
    />
  );
};

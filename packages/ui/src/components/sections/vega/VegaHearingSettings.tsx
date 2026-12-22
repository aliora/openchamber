import React, { useCallback, useEffect, useState } from 'react';

import { SettingsCardPill } from '@/components/sections/shared/SettingsCards';
import { SettingsChipGroup, SettingsFieldRow } from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n';
import { runtimeFetch } from '@/lib/runtime-fetch';
import {
    VEGA_DEFAULTS,
    VEGA_STT_FALLBACK_ENGINES,
    VEGA_STT_LOCAL_MODELS,
    VEGA_STT_PRIMARY_ENGINES,
    localHearingEngines,
    type VegaSttFallback,
    type VegaSttPrimary,
} from '@/lib/vega/vega-settings';

const STATUS_POLL_MS = 2000;

interface HearingModelState {
    id: string;
    installed: boolean;
    downloading: boolean;
    downloadProgress: number | null;
    downloadError: string | null;
}

interface HearingRuntimeState {
    available: boolean;
    installing: boolean;
    progress: number | null;
    error: string | null;
}

interface HearingStatus {
    models: HearingModelState[];
    runtime: HearingRuntimeState | null;
}

// Engine names are product names, so they stay untranslated.
const ENGINE_LABELS: Record<VegaSttPrimary, string> = {
    'gemini-3.5-flash': 'Gemini 3.5 Flash',
    'gemini-3.8-flash': 'Gemini 3.8 Flash',
    'whisper-base': 'Whisper base',
    'whisper-turbo': 'Whisper turbo',
};

/** Reads the host's dictation status, polling while a download or install runs. */
const useHearingStatus = () => {
    const [status, setStatus] = useState<HearingStatus>({ models: [], runtime: null });

    const refresh = useCallback(async () => {
        try {
            const response = await runtimeFetch('/api/dictation/status', { query: { provider: 'local' } });
            if (!response.ok) return;
            const data = await response.json();
            setStatus({ models: Array.isArray(data?.models) ? data.models : [], runtime: data?.runtime ?? null });
        } catch {
            // Display-only status; keep the previous state on fetch failure.
        }
    }, []);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const busy = Boolean(status.runtime?.installing) || status.models.some((model) => model.downloading);
    useEffect(() => {
        if (!busy) return;
        const interval = setInterval(() => void refresh(), STATUS_POLL_MS);
        return () => clearInterval(interval);
    }, [busy, refresh]);

    const post = useCallback(async (path: string) => {
        try {
            await runtimeFetch(path, { method: 'POST' });
        } finally {
            await refresh();
        }
    }, [refresh]);

    return { status, post };
};

const percent = (progress: number | null) => (progress === null ? '' : ` ${progress}%`);

const InstallRow: React.FC<{
    label: string;
    installed: boolean;
    busy: boolean;
    progress: number | null;
    error: string | null;
    onInstall: () => void;
}> = ({ label, installed, busy, progress, error, onInstall }) => {
    const { t } = useI18n();
    return (
        <SettingsFieldRow label={label} info={error ?? undefined}>
            {installed ? (
                <SettingsCardPill tone="success">{t('settings.vega.hearing.installed')}</SettingsCardPill>
            ) : busy ? (
                <SettingsCardPill tone="neutral">{`${t('settings.vega.hearing.installing')}${percent(progress)}`}</SettingsCardPill>
            ) : (
                <Button size="sm" variant="outline" onClick={onInstall}>
                    {t(error ? 'settings.vega.hearing.retry' : 'settings.vega.hearing.install')}
                </Button>
            )}
        </SettingsFieldRow>
    );
};

export const VegaHearingSettings: React.FC<{
    primary: VegaSttPrimary | undefined;
    fallback: VegaSttFallback | undefined;
    onChange: (patch: { vegaSttPrimary?: VegaSttPrimary; vegaSttFallback?: VegaSttFallback }) => void;
}> = ({ primary = VEGA_DEFAULTS.sttPrimary, fallback = VEGA_DEFAULTS.sttFallback, onChange }) => {
    const { t } = useI18n();
    const { status, post } = useHearingStatus();
    const localEngines = localHearingEngines(primary, fallback);
    const runtime = status.runtime;

    return (
        <>
            <SettingsFieldRow label={t('settings.vega.hearing.primary')} info={t('settings.vega.hearing.primaryInfo')}>
                <SettingsChipGroup
                    value={primary}
                    onChange={(value) => onChange({ vegaSttPrimary: value })}
                    aria-label={t('settings.vega.hearing.primary')}
                    options={VEGA_STT_PRIMARY_ENGINES.map((value) => ({ value, label: ENGINE_LABELS[value] }))}
                />
            </SettingsFieldRow>
            <SettingsFieldRow label={t('settings.vega.hearing.fallback')} info={t('settings.vega.hearing.fallbackInfo')}>
                <SettingsChipGroup
                    value={fallback}
                    onChange={(value) => onChange({ vegaSttFallback: value })}
                    aria-label={t('settings.vega.hearing.fallback')}
                    options={VEGA_STT_FALLBACK_ENGINES.map((value) => ({
                        value,
                        label: value === 'text' ? t('settings.vega.hearing.textMode') : ENGINE_LABELS[value],
                    }))}
                />
            </SettingsFieldRow>
            {localEngines.length > 0 && runtime && !runtime.available ? (
                <InstallRow
                    label={t('settings.vega.hearing.runtime')}
                    installed={false}
                    busy={runtime.installing}
                    progress={runtime.progress}
                    error={runtime.error}
                    onInstall={() => void post('/api/dictation/runtime/install')}
                />
            ) : null}
            {localEngines.map((engine) => {
                const id = VEGA_STT_LOCAL_MODELS[engine];
                const model = status.models.find((entry) => entry.id === id);
                if (!id || !model) return null;
                return (
                    <InstallRow
                        key={id}
                        label={ENGINE_LABELS[engine]}
                        installed={model.installed}
                        busy={model.downloading}
                        progress={model.downloadProgress}
                        error={model.downloadError}
                        onInstall={() => void post(`/api/dictation/models/${encodeURIComponent(id)}/download`)}
                    />
                );
            })}
        </>
    );
};

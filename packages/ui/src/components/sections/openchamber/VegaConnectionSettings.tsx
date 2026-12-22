import React, { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { Icon } from '@/components/icon/Icon';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui';
import { SettingsStackedField, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
    hostDraftFrom,
    hostPatchFrom,
    saveVegaHosts,
    testVegaConnection,
    updateVegaConfig,
    VegaKeyRejectedError,
    type VegaConfig,
    type VegaHostDraft,
    type VegaSecretState,
    type VegaTestResult,
} from '@/lib/vega/vega-config-api';

const TEXT_INPUT_CLASS = 'oc-surface-elevated oc-raised oc-field w-full min-w-0 h-8 rounded-md bg-surface-elevated px-3 typography-ui-label text-foreground placeholder:text-muted-foreground focus:outline-none';

const lastFour = (secret: VegaSecretState): string => (secret.last4 ? ` · ••••${secret.last4}` : '');

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const TestResultLine: React.FC<{ result: VegaTestResult | null }> = ({ result }) => {
    const { t } = useI18n();
    if (!result) return null;
    return (
        <p
            role="status"
            className={cn('typography-meta break-words', result.ok ? 'text-[var(--status-success)]' : 'text-[var(--status-error)]')}
        >
            {result.ok ? t('settings.voice.page.vega.testOk') : t('settings.voice.page.vega.testFailed', { error: result.error ?? '' })}
        </p>
    );
};

const TestButton: React.FC<{ onTest: () => Promise<VegaTestResult>; disabled?: boolean }> = ({ onTest, disabled }) => {
    const { t } = useI18n();
    const [testing, setTesting] = useState(false);
    const [result, setResult] = useState<VegaTestResult | null>(null);
    const run = async () => {
        setTesting(true);
        setResult(null);
        try {
            setResult(await onTest());
        } catch (error) {
            setResult({ ok: false, error: errorText(error) });
        } finally {
            setTesting(false);
        }
    };
    return (
        <div className="space-y-1">
            <Button size="sm" variant="outline" onClick={() => void run()} disabled={disabled || testing}>
                {testing ? t('settings.voice.page.vega.testing') : t('settings.voice.page.vega.test')}
            </Button>
            <TestResultLine result={result} />
        </div>
    );
};

const keyStatus = (geminiKey: VegaConfig['geminiKey'], t: ReturnType<typeof useI18n>['t']): string => {
    if (geminiKey.source === 'stored') return `${t('settings.voice.page.vega.keyStored')}${lastFour(geminiKey)}`;
    if (geminiKey.source === 'env') return `${t('settings.voice.page.vega.keyEnv', { envName: geminiKey.envName ?? '' })}${lastFour(geminiKey)}`;
    return t('settings.voice.page.vega.keyNone', { envName: geminiKey.envName ?? '' });
};

/** The Gemini key: typed once, never shown back, only whether and where it is set and its last four characters. */
export const VegaGeminiKeyField: React.FC<{ config: VegaConfig | null; onChange: (config: VegaConfig) => void }> = ({ config, onChange }) => {
    const { t } = useI18n();
    const [draft, setDraft] = useState('');
    const [saving, setSaving] = useState(false);
    const { confirm, dialog } = useConfirmDialog();

    const save = async (patch: { geminiKey: string } | { clear: ['geminiKey'] }) => {
        setSaving(true);
        try {
            onChange(await updateVegaConfig(patch));
            setDraft('');
        } catch (error) {
            toast.error(error instanceof VegaKeyRejectedError
                ? t('settings.vega.keyRejected', { error: errorText(error) })
                : t('settings.voice.page.vega.saveFailed', { error: errorText(error) }));
        } finally {
            setSaving(false);
        }
    };
    const commitDraft = () => {
        const value = draft.trim();
        if (value) void save({ geminiKey: value });
    };
    const clear = async () => {
        const confirmed = await confirm({
            title: t('settings.voice.page.keyClear.title'),
            message: t('settings.voice.page.keyClear.message'),
            action: t('settings.voice.page.keyClear.action'),
            destructive: true,
        });
        if (confirmed) await save({ clear: ['geminiKey'] });
    };
    const geminiKey = config?.geminiKey;

    return (
        <SettingsStackedField
            label={(
                <span className={cn(geminiKey && !geminiKey.set && 'text-[var(--status-error)]')}>
                    {t('settings.voice.page.vega.geminiKey')}
                </span>
            )}
            info={t('settings.voice.page.vega.geminiKeyInfo')}
            description={geminiKey ? keyStatus(geminiKey, t) : null}
            controlClassName="flex-col items-stretch"
        >
            <div className="relative">
                <input
                    type="password"
                    autoComplete="off"
                    value={draft}
                    disabled={saving || !config}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={commitDraft}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') commitDraft();
                    }}
                    placeholder={geminiKey?.source === 'stored' ? t('settings.voice.page.vega.keyReplacePlaceholder') : 'AIza...'}
                    aria-label={t('settings.voice.page.vega.geminiKey')}
                    className={cn(TEXT_INPUT_CLASS, geminiKey?.source === 'stored' && 'pe-8')}
                />
                {geminiKey?.source === 'stored' && !draft && (
                    <button
                        type="button"
                        onClick={() => void clear()}
                        disabled={saving}
                        aria-label={t('settings.voice.page.vega.keyRemove')}
                        title={t('settings.voice.page.vega.keyRemove')}
                        className="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                        <Icon name="close" className="w-3.5 h-3.5" />
                    </button>
                )}
            </div>
            <TestButton onTest={() => testVegaConnection({ target: 'gemini' })} disabled={!geminiKey?.set} />
            {dialog}
        </SettingsStackedField>
    );
};

const EMPTY_HOST: VegaHostDraft = { id: '', label: '', url: '', readRoots: '', token: '', clearToken: false };

const HostCard: React.FC<{
    draft: VegaHostDraft;
    saved: VegaConfig['hosts'][number] | undefined;
    onChange: (draft: VegaHostDraft) => void;
    onRemove: () => void;
    dirty: boolean;
}> = ({ draft, saved, onChange, onRemove, dirty }) => {
    const { t } = useI18n();
    const field = (key: 'id' | 'label' | 'url' | 'token', label: string, placeholder: string, type = 'text') => (
        <label className="block space-y-1">
            <span className="typography-micro text-muted-foreground">{label}</span>
            <input
                type={type}
                autoComplete="off"
                value={draft[key]}
                onChange={(event) => onChange({ ...draft, [key]: event.target.value })}
                placeholder={placeholder}
                className={TEXT_INPUT_CLASS}
            />
        </label>
    );
    const tokenStored = saved?.token.set && saved.url === draft.url.trim() && !draft.clearToken;

    return (
        <div className="space-y-2 rounded-md bg-[var(--surface-muted)] p-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {field('id', t('settings.voice.page.vega.hostId'), 'pi5')}
                {field('label', t('settings.voice.page.vega.hostLabel'), 'Pi 5')}
            </div>
            {field('url', t('settings.voice.page.vega.hostUrl'), 'http://192.168.1.20:3000')}
            {field('token', t('settings.voice.page.vega.hostToken'), tokenStored ? t('settings.voice.page.vega.keyReplacePlaceholder') : '', 'password')}
            <div className="flex flex-wrap items-center gap-2">
                <p className={SETTINGS_HELPER_CLASS}>
                    {tokenStored ? `${t('settings.voice.page.vega.hostTokenSet')}${lastFour(saved.token)}` : t('settings.voice.page.vega.hostTokenNone')}
                </p>
                {tokenStored && !draft.token && (
                    <Button size="xs" variant="ghost" onClick={() => onChange({ ...draft, clearToken: true })}>
                        {t('settings.voice.page.vega.hostTokenClear')}
                    </Button>
                )}
            </div>
            <label className="block space-y-1">
                <span className="typography-micro text-muted-foreground">{t('settings.voice.page.vega.hostReadRoots')}</span>
                <Textarea
                    value={draft.readRoots}
                    onChange={(event) => onChange({ ...draft, readRoots: event.target.value })}
                    placeholder={t('settings.voice.page.vega.patternsPlaceholder')}
                    rows={2}
                    className="w-full typography-meta bg-transparent"
                />
            </label>
            <div className="flex flex-wrap items-start justify-between gap-2">
                {saved && !dirty ? (
                    <TestButton onTest={() => testVegaConnection({ target: 'host', hostId: saved.id })} />
                ) : (
                    <span />
                )}
                <Button size="xs" variant="ghost" className="text-muted-foreground hover:text-[var(--status-error)]" onClick={onRemove}>
                    {t('settings.voice.page.vega.hostRemove')}
                </Button>
            </div>
        </div>
    );
};

const sameDrafts = (left: VegaHostDraft[], right: VegaHostDraft[]) => JSON.stringify(left) === JSON.stringify(right);

/** Remote OpenChamber servers Vega can start work on; tokens are write-only. Saving reconnects Vega. */
export const VegaHostsSettings: React.FC<{ config: VegaConfig | null; onChange: (config: VegaConfig) => void }> = ({ config, onChange }) => {
    const { t } = useI18n();
    const [drafts, setDrafts] = useState<VegaHostDraft[]>([]);
    const [saving, setSaving] = useState(false);
    const savedDrafts = config?.hosts.map(hostDraftFrom) ?? [];
    const dirty = !sameDrafts(drafts, savedDrafts);

    useEffect(() => {
        setDrafts(config?.hosts.map(hostDraftFrom) ?? []);
    }, [config]);

    const save = async () => {
        setSaving(true);
        try {
            const { config: saved, reconnectError } = await saveVegaHosts(drafts.map(hostPatchFrom));
            onChange(saved);
            if (reconnectError) toast.warning(t('settings.voice.page.vega.hostsSavedReconnectFailed', { error: reconnectError }));
            else toast.success(t('settings.voice.page.vega.hostsSaved'));
        } catch (error) {
            toast.error(t('settings.voice.page.vega.saveFailed', { error: errorText(error) }));
        } finally {
            setSaving(false);
        }
    };

    return (
        <SettingsStackedField
            label={t('settings.voice.page.vega.hosts')}
            info={t('settings.voice.page.vega.hostsInfo')}
            description={config?.hostsError ? t('settings.voice.page.vega.hostsUnreadable', { error: config.hostsError }) : null}
            controlClassName="flex-col items-stretch max-w-[32rem]"
        >
            {drafts.map((draft, index) => (
                <HostCard
                    key={index}
                    draft={draft}
                    saved={config?.hosts.find((host) => host.id === draft.id.trim())}
                    dirty={!sameDrafts([draft], [savedDrafts[index] ?? EMPTY_HOST])}
                    onChange={(next) => setDrafts((current) => current.map((entry, at) => (at === index ? next : entry)))}
                    onRemove={() => setDrafts((current) => current.filter((_, at) => at !== index))}
                />
            ))}
            <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={() => setDrafts((current) => [...current, EMPTY_HOST])} disabled={!config}>
                    {t('settings.voice.page.vega.hostAdd')}
                </Button>
                {dirty && (
                    <Button size="sm" onClick={() => void save()} disabled={saving}>
                        {t('settings.voice.page.vega.hostsSave')}
                    </Button>
                )}
            </div>
        </SettingsStackedField>
    );
};


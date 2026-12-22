import React, { useState } from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { fetchVegaConfig, testVegaConnection, updateVegaConfig, VegaKeyRejectedError, type VegaConfig, type VegaTestResult } from '@/lib/vega/vega-config-api';
import type { VegaHostStatus } from '@/lib/vega/useVegaHostStatus';
import type { VegaSettingsValues } from '@/lib/vega/useVegaSettings';
import { vegaSetupSteps, type VegaSetupStep } from '@/lib/vega/vega-setup';
import { VEGA_DEFAULTS } from '@/lib/vega/vega-settings';
import { useUIStore } from '@/stores/useUIStore';
import { VegaAdvancedConnection } from './VegaAdvancedConnection';
import { VegaEngineChoices, VegaHostChoices, VegaVoiceChoices } from './VegaChoices';

const STEP_DESCRIPTION: Record<VegaSetupStep, I18nKey> = {
    engine: 'settings.vega.wizard.engine',
    key: 'settings.vega.wizard.key',
    voice: 'settings.vega.wizard.voice',
    host: 'settings.vega.wizard.host',
    done: 'settings.vega.wizard.done',
};

const KEY_LINKS = {
    vertex: 'https://cloud.google.com/vertex-ai/generative-ai/docs/start/express-mode/overview',
    aistudio: 'https://aistudio.google.com/apikey',
} as const;

const INPUT_CLASS = 'oc-surface-elevated oc-raised oc-field w-full min-w-0 h-8 rounded-md bg-surface-elevated px-3 typography-ui-label text-foreground placeholder:text-muted-foreground focus:outline-none';

const KeyStep: React.FC<{
    config: VegaConfig | null;
    values: VegaSettingsValues;
    save: (patch: VegaSettingsValues) => Promise<unknown>;
    checking: boolean;
    result: VegaTestResult | null;
    onCheck: (key: string) => void;
    onEndpointSaved: () => void;
}> = ({ config, values, save, checking, result, onCheck, onEndpointSaved }) => {
    const { t } = useI18n();
    const [draft, setDraft] = useState('');
    const endpoint = values.vegaGeminiEndpoint ?? VEGA_DEFAULTS.geminiEndpoint;
    const submit = () => {
        if (!draft.trim()) return;
        onCheck(draft.trim());
        setDraft('');
    };

    return (
        <div className="space-y-3">
            {config?.geminiKey.set ? (
                <p className="typography-meta text-muted-foreground">
                    {t('settings.vega.wizard.keySaved', { last4: config.geminiKey.last4 ?? '••••' })}
                </p>
            ) : null}
            <div className="flex flex-col gap-2 sm:flex-row">
                <input
                    type="password"
                    autoComplete="off"
                    value={draft}
                    disabled={checking}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') submit();
                    }}
                    placeholder={config?.geminiKey.set ? t('settings.voice.page.vega.keyReplacePlaceholder') : 'AIza...'}
                    aria-label={t('settings.voice.page.vega.geminiKey')}
                    className={INPUT_CLASS}
                />
                <Button size="sm" disabled={checking || !draft.trim()} onClick={submit}>
                    {t('settings.vega.wizard.saveAndTest')}
                </Button>
            </div>
            <a href={KEY_LINKS[endpoint]} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 typography-meta text-[var(--primary-text)] hover:underline">
                <Icon name="external-link" className="size-3.5" />
                {t(endpoint === 'vertex' ? 'settings.vega.wizard.keyLinkVertex' : 'settings.vega.wizard.keyLinkAiStudio')}
            </a>
            <p role="status" className={cn('typography-meta break-words', checking ? 'text-muted-foreground' : result?.ok ? 'text-[var(--status-success)]' : 'text-[var(--status-error)]')}>
                {checking ? t('settings.voice.page.vega.testing') : null}
                {!checking && result ? (result.ok ? t('settings.voice.page.vega.testOk') : t('settings.voice.page.vega.testFailed', { error: result.error ?? '' })) : null}
            </p>
            <VegaAdvancedConnection values={values} save={save} onEndpointSaved={onEndpointSaved} />
        </div>
    );
};

export const VegaSetupWizard: React.FC<{
    open: boolean;
    onClose: () => void;
    values: VegaSettingsValues;
    save: (patch: VegaSettingsValues) => Promise<unknown>;
    config: VegaConfig | null;
    onConfig: (config: VegaConfig) => void;
    hostStatus: ReadonlyMap<string, VegaHostStatus>;
}> = ({ open, onClose, values, save, config, onConfig, hostStatus }) => {
    const { t } = useI18n();
    const [step, setStep] = useState<VegaSetupStep>('engine');
    const [keyResult, setKeyResult] = useState<VegaTestResult | null>(null);
    const [checking, setChecking] = useState(false);
    const engine = values.vegaVoiceEngine ?? VEGA_DEFAULTS.voiceEngine;
    const steps = vegaSetupSteps(engine);
    const index = Math.max(steps.indexOf(step), 0);

    const checkKey = async (key?: string) => {
        setChecking(true);
        setKeyResult(null);
        try {
            if (key) onConfig(await updateVegaConfig({ geminiKey: key }));
            setKeyResult(await testVegaConnection({ target: 'gemini' }));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            setKeyResult({ ok: false, error: error instanceof VegaKeyRejectedError ? t('settings.vega.keyRejected', { error: message }) : message });
        } finally {
            setChecking(false);
        }
    };

    // A key that is already saved is tried as soon as its step opens.
    const goTo = (next: VegaSetupStep) => {
        setStep(next);
        if (next === 'key' && config?.geminiKey.set && !keyResult?.ok) void checkKey();
    };

    const finish = () => {
        useUIStore.getState().setVegaEnabled(true);
        onClose();
    };

    return (
        <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
            <DialogContent className="max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{t('settings.vega.wizard.title')}</DialogTitle>
                    <DialogDescription>
                        <span className="me-2 typography-micro text-muted-foreground">{t('settings.vega.wizard.stepOf', { current: index + 1, total: steps.length })}</span>
                        {t(STEP_DESCRIPTION[step])}
                    </DialogDescription>
                </DialogHeader>

                <div className="max-h-[60vh] overflow-y-auto">
                    {step === 'engine' ? <VegaEngineChoices value={engine} onChange={(value) => void save({ vegaVoiceEngine: value })} /> : null}
                    {step === 'key' ? (
                        <KeyStep config={config} values={values} save={save} checking={checking} result={keyResult} onCheck={(key) => void checkKey(key)} onEndpointSaved={() => void fetchVegaConfig().then(onConfig)} />
                    ) : null}
                    {step === 'voice' ? (
                        <VegaVoiceChoices
                            value={values.vegaVoice ?? VEGA_DEFAULTS.voice}
                            onChange={(voice) => void save({ vegaVoice: voice })}
                            canPreview={Boolean(config?.geminiKey.set)}
                        />
                    ) : null}
                    {step === 'host' ? (
                        <VegaHostChoices
                            value={values.vegaDefaultHostId ?? VEGA_DEFAULTS.hostId}
                            onChange={(hostId) => void save({ vegaDefaultHostId: hostId })}
                            hosts={config?.hosts ?? []}
                            status={hostStatus}
                        />
                    ) : null}
                    {step === 'done' ? (
                        <div className="flex items-center gap-3 rounded-xl bg-[var(--status-success)]/10 p-4">
                            <Icon name="check" className="size-5 text-[var(--status-success)]" />
                            <p className="typography-ui-label text-foreground">{t('settings.vega.wizard.ready')}</p>
                        </div>
                    ) : null}
                </div>

                <DialogFooter>
                    {step !== 'done' ? <Button variant="ghost" onClick={onClose}>{t('settings.vega.wizard.notNow')}</Button> : null}
                    {index > 0 && step !== 'done' ? (
                        <Button variant="outline" onClick={() => goTo(steps[index - 1])}>{t('settings.vega.wizard.back')}</Button>
                    ) : null}
                    {step === 'done' ? (
                        <Button onClick={finish}>{t('settings.vega.wizard.finish')}</Button>
                    ) : (
                        <Button
                            variant={step === 'key' && !keyResult?.ok ? 'outline' : 'default'}
                            disabled={step === 'key' && (checking || !config?.geminiKey.set)}
                            onClick={() => goTo(steps[index + 1])}
                        >
                            {step === 'key' && !keyResult?.ok ? t('settings.vega.wizard.continueAnyway') : t('settings.vega.wizard.continue')}
                        </Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};

import React, { useEffect, useState } from 'react';

import { VegaGeminiKeyField, VegaHostsSettings } from '@/components/sections/openchamber/VegaConnectionSettings';
import { VoiceApiKeyField } from '@/components/sections/openchamber/VoiceSettings';
import { SettingsPageLayout } from '@/components/sections/shared/SettingsPageLayout';
import {
    SettingsCheckboxRow,
    SettingsChipGroup,
    SettingsFieldRow,
    SettingsSection,
    SettingsStackedField,
    SETTINGS_NUMBER_INPUT_CLASS,
    SETTINGS_NUMBER_STEPPER_ROW_CLASS,
    SETTINGS_NUMBER_UNIT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { NumberInput } from '@/components/ui/number-input';
import { Textarea } from '@/components/ui/textarea';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { useVegaConfig } from '@/lib/vega/useVegaConfig';
import { useVegaHostStatus } from '@/lib/vega/useVegaHostStatus';
import { useVegaSettings, type VegaSettingsValues } from '@/lib/vega/useVegaSettings';
import { reconnectVega } from '@/lib/vega/vega-config-api';
import { settleSetupOpen, shouldOfferVegaSetup } from '@/lib/vega/vega-setup';
import {
    VEGA_DEFAULTS,
    VEGA_DEFAULT_STT_HINTS,
    VEGA_END_OF_SPEECH_MS,
    VEGA_SILENCE_TIMEOUT_MAX_SEC,
    VEGA_SILENCE_TIMEOUT_MIN_SEC,
    VEGA_STT_LOCAL_MODELS,
    sanitizeVegaPatterns,
    type VegaEndOfSpeechMs,
} from '@/lib/vega/vega-settings';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { VegaAdvancedConnection } from './VegaAdvancedConnection';
import { VegaAlwaysApprovals } from './VegaAlwaysApprovals';
import { VegaBrainModelChoices, VegaEngineChoices, VegaHostChoices, VegaVoiceChoices } from './VegaChoices';
import { VegaHearingSettings } from './VegaHearingSettings';
import { VegaSetupWizard } from './VegaSetupWizard';

const INPUT_CLASS = 'oc-surface-elevated oc-raised oc-field w-full min-w-0 h-8 rounded-md bg-surface-elevated px-3 typography-ui-label text-foreground placeholder:text-muted-foreground focus:outline-none';
const END_OF_SPEECH_VALUES = { '300': 300, '500': 500, '700': 700 } as const satisfies Record<VegaEndOfSpeechMs, number>;
// Closing setup keeps it closed for this browser tab; a missing key still shows in red on the page.
const SETUP_DISMISSED_KEY = 'vega.setup.dismissed';

type TextKey = 'vegaElevenVoice' | 'vegaFallbackVoice' | 'vegaVaultDir';
type PatternKey = 'vegaCriticalPatterns' | 'vegaVoiceApprovable' | 'vegaSttHints';

const TextField: React.FC<{
    value: string;
    label: string;
    info: string;
    placeholder: string;
    onCommit: (value: string) => void;
}> = ({ value, label, info, placeholder, onCommit }) => {
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <SettingsStackedField label={label} info={info}>
            <input
                type="text"
                value={draft ?? value}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => {
                    if (draft !== null && draft.trim() !== value) onCommit(draft.trim());
                    setDraft(null);
                }}
                placeholder={placeholder}
                aria-label={label}
                className={INPUT_CLASS}
            />
        </SettingsStackedField>
    );
};

const PatternField: React.FC<{ value: readonly string[]; label: string; info: string; onCommit: (value: string[]) => void }> = ({ value, label, info, onCommit }) => {
    const { t } = useI18n();
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <SettingsStackedField label={label} info={info}>
            <Textarea
                value={draft ?? value.join('\n')}
                onChange={(event) => setDraft(event.target.value)}
                onBlur={() => {
                    if (draft !== null) onCommit(sanitizeVegaPatterns(draft.split('\n')));
                    setDraft(null);
                }}
                placeholder={t('settings.voice.page.vega.patternsPlaceholder')}
                aria-label={label}
                rows={3}
                className="w-full typography-meta bg-transparent"
            />
        </SettingsStackedField>
    );
};

export const VegaPage: React.FC = () => {
    const { t } = useI18n();
    const vegaEnabled = useUIStore((state) => state.vegaEnabled);
    const setVegaEnabled = useUIStore((state) => state.setVegaEnabled);
    const { values, loaded, save } = useVegaSettings();
    const { config, setConfig, reload } = useVegaConfig();
    const hostStatus = useVegaHostStatus(config?.hosts);
    const [setupOpen, setSetupOpen] = useState<boolean | null>(null);
    const engine = values.vegaVoiceEngine ?? VEGA_DEFAULTS.voiceEngine;

    const elevenLabsKeySet = useConfigStore((state) => state.voiceApiKeys.elevenlabs);
    const refreshVoiceApiKeys = useConfigStore((state) => state.refreshVoiceApiKeys);
    const [voiceKeysLoaded, setVoiceKeysLoaded] = useState(false);
    useEffect(() => {
        void refreshVoiceApiKeys({ force: true }).finally(() => setVoiceKeysLoaded(true));
    }, [refreshVoiceApiKeys]);
    // The fallback engine hears on this machine, whichever engine is chosen below.
    const chosenHearing = values.vegaSttPrimary ?? VEGA_DEFAULTS.sttPrimary;
    const hearingEngine = engine === 'fallback' && !(chosenHearing in VEGA_STT_LOCAL_MODELS) ? 'whisper-base' : chosenHearing;

    const ready = loaded && voiceKeysLoaded && config !== null;
    const settled = settleSetupOpen(setupOpen, {
        ready,
        offered: ready && shouldOfferVegaSetup({
            engine,
            keySet: config.geminiKey.set || elevenLabsKeySet,
            dismissed: sessionStorage.getItem(SETUP_DISMISSED_KEY) === '1',
        }),
    });
    if (settled !== setupOpen) setSetupOpen(settled);
    const wizardOpen = settled === true;
    const closeSetup = () => {
        sessionStorage.setItem(SETUP_DISMISSED_KEY, '1');
        setSetupOpen(false);
    };

    const saveText = (key: TextKey, value: string) => {
        const saved = save({ [key]: value });
        // Vega reads the memory folder only when it starts.
        if (key === 'vegaVaultDir') void saved.then(reconnectVega).catch((error) => console.warn('Failed to reconnect Vega:', error));
    };
    const savePatterns = (key: PatternKey, value: string[]) => void save({ [key]: value });
    const set = (patch: VegaSettingsValues) => void save(patch);
    const section = (key: I18nKey) => t(key);

    return (
        <SettingsPageLayout
            title={t('settings.page.vega.title')}
            description={t('settings.vega.page.description')}
            headerEnd={<Button size="sm" variant="outline" onClick={() => setSetupOpen(true)}>{t('settings.vega.setup.open')}</Button>}
            className="[&>section:first-of-type]:pt-8"
        >
            <SettingsSection divider={false} settingsItem="vega.enable">
                <SettingsCheckboxRow
                    checked={vegaEnabled}
                    onChange={setVegaEnabled}
                    label={t('settings.voice.page.vega.enable')}
                    ariaLabel={t('settings.voice.page.vega.enable')}
                    info={t('settings.voice.page.vega.enableInfo')}
                />
            </SettingsSection>

            <SettingsSection title={section('settings.vega.section.engine')} description={t('settings.voice.page.vega.enginePrivacy')} settingsItem="vega.engine">
                <VegaEngineChoices value={engine} onChange={(value) => set({ vegaVoiceEngine: value })} />
            </SettingsSection>

            <SettingsSection title={section('settings.vega.section.brain')} description={t('settings.vega.brain.info')} settingsItem="vega.brain">
                <VegaBrainModelChoices value={values.vegaBrainModel ?? VEGA_DEFAULTS.brainModel} onChange={(value) => set({ vegaBrainModel: value })} />
            </SettingsSection>

            <SettingsSection title={section('settings.vega.section.hearing')} description={t('settings.vega.hearing.info')} contentClassName="space-y-3" settingsItem="vega.hearing">
                <VegaHearingSettings primary={hearingEngine} fallback={values.vegaSttFallback} onChange={set} />
                <PatternField
                    value={values.vegaSttHints ?? VEGA_DEFAULT_STT_HINTS}
                    label={t('settings.vega.hearing.hints')}
                    info={t('settings.vega.hearing.hintsInfo')}
                    onCommit={(value) => savePatterns('vegaSttHints', value)}
                />
            </SettingsSection>

            {engine !== 'fallback' ? (
                <SettingsSection title={section('settings.vega.section.connection')} contentClassName="space-y-3" settingsItem="vega.connection">
                    <SettingsStackedField label={t('settings.vega.elevenLabs.key')} info={t('settings.vega.elevenLabs.keyInfo')}>
                        <VoiceApiKeyField kind="elevenlabs" />
                    </SettingsStackedField>
                    <VegaGeminiKeyField config={config} onChange={setConfig} />
                    <VegaAdvancedConnection values={values} save={save} onEndpointSaved={reload} />
                </SettingsSection>
            ) : null}

            <SettingsSection title={section('settings.vega.section.voice')} contentClassName="space-y-3" settingsItem="vega.voice">
                {engine !== 'fallback' ? (
                    <TextField
                        value={values.vegaElevenVoice ?? ''}
                        label={t('settings.vega.elevenLabs.voice')}
                        info={t('settings.vega.elevenLabs.voiceInfo')}
                        placeholder={VEGA_DEFAULTS.elevenVoice}
                        onCommit={(value) => saveText('vegaElevenVoice', value)}
                    />
                ) : null}
                {engine !== 'fallback' ? (
                    <VegaVoiceChoices
                        value={values.vegaVoice ?? VEGA_DEFAULTS.voice}
                        onChange={(voice) => set({ vegaVoice: voice })}
                        canPreview={Boolean(config?.geminiKey.set)}
                    />
                ) : null}
                <TextField
                    value={values.vegaFallbackVoice ?? ''}
                    label={t('settings.voice.page.vega.fallbackVoice')}
                    info={t('settings.voice.page.vega.fallbackVoiceInfo')}
                    placeholder={VEGA_DEFAULTS.fallbackVoice}
                    onCommit={(value) => saveText('vegaFallbackVoice', value)}
                />
            </SettingsSection>

            <SettingsSection
                title={section('settings.vega.section.host')}
                description={t('settings.vega.host.description')}
                contentClassName="space-y-4"
                settingsItem="vega.host"
            >
                <VegaHostChoices
                    value={values.vegaDefaultHostId ?? VEGA_DEFAULTS.hostId}
                    onChange={(hostId) => set({ vegaDefaultHostId: hostId })}
                    hosts={config?.hosts ?? []}
                    status={hostStatus}
                />
                <VegaHostsSettings config={config} onChange={setConfig} />
            </SettingsSection>

            <SettingsSection title={section('settings.vega.section.conversation')} contentClassName="space-y-3" settingsItem="vega.conversation">
                <SettingsFieldRow label={t('settings.voice.page.vega.endOfSpeech')} info={t('settings.voice.page.vega.endOfSpeechInfo')}>
                    <SettingsChipGroup
                        value={`${values.vegaEndOfSpeechMs ?? VEGA_DEFAULTS.endOfSpeechMs}` as VegaEndOfSpeechMs}
                        onChange={(value) => set({ vegaEndOfSpeechMs: END_OF_SPEECH_VALUES[value] })}
                        aria-label={t('settings.voice.page.vega.endOfSpeech')}
                        options={VEGA_END_OF_SPEECH_MS.map((value) => ({ value, label: `${value} ${t('settings.voice.page.vega.millisecondsUnit')}` }))}
                    />
                </SettingsFieldRow>
                <SettingsFieldRow label={t('settings.voice.page.vega.silenceTimeout')} info={t('settings.voice.page.vega.silenceTimeoutInfo')}>
                    <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
                        <NumberInput
                            value={values.vegaSilenceTimeoutSec ?? VEGA_DEFAULTS.silenceTimeoutSec}
                            onValueChange={(value) => set({ vegaSilenceTimeoutSec: value })}
                            min={VEGA_SILENCE_TIMEOUT_MIN_SEC}
                            max={VEGA_SILENCE_TIMEOUT_MAX_SEC}
                            step={5}
                            className={SETTINGS_NUMBER_INPUT_CLASS}
                            deferExternalValueWhileFocused
                            aria-label={t('settings.voice.page.vega.silenceTimeout')}
                        />
                        <span className={SETTINGS_NUMBER_UNIT_CLASS}>{t('settings.voice.page.vega.secondsUnit')}</span>
                    </div>
                </SettingsFieldRow>
                <TextField
                    value={values.vegaVaultDir ?? ''}
                    label={t('settings.voice.page.vega.vaultDir')}
                    info={t('settings.voice.page.vega.vaultDirInfo')}
                    placeholder=""
                    onCommit={(value) => saveText('vegaVaultDir', value)}
                />
                <PatternField
                    value={values.vegaVoiceApprovable ?? []}
                    label={t('settings.voice.page.vega.voiceApprovable')}
                    info={t('settings.voice.page.vega.voiceApprovableInfo')}
                    onCommit={(value) => savePatterns('vegaVoiceApprovable', value)}
                />
                <PatternField
                    value={values.vegaCriticalPatterns ?? []}
                    label={t('settings.voice.page.vega.criticalPatterns')}
                    info={t('settings.voice.page.vega.criticalPatternsInfo')}
                    onCommit={(value) => savePatterns('vegaCriticalPatterns', value)}
                />
            </SettingsSection>

            <VegaAlwaysApprovals />

            <SettingsSection
                title={t('vega.settings.limitFallback.title')}
                description={t('vega.settings.limitFallback.description')}
                settingsItem="vega.limit-fallback"
            >
                <div>
                    <Button size="sm" variant="outline" onClick={() => useUIStore.getState().setSettingsPage('providers')}>
                        {t('vega.settings.limitFallback.open')}
                    </Button>
                </div>
            </SettingsSection>

            {wizardOpen ? (
                <VegaSetupWizard
                    open
                    onClose={closeSetup}
                    values={values}
                    save={save}
                    config={config}
                    onConfig={setConfig}
                    hostStatus={hostStatus}
                />
            ) : null}
        </SettingsPageLayout>
    );
};

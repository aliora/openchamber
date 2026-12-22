import React, { useState } from 'react';

import { Icon } from '@/components/icon/Icon';
import { SettingsChipGroup, SettingsStackedField } from '@/components/sections/shared/SettingsSection';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useI18n } from '@/lib/i18n';
import type { VegaSettingsValues } from '@/lib/vega/useVegaSettings';
import { VEGA_DEFAULTS, VEGA_GEMINI_ENDPOINTS, VEGA_MODELS_BY_ENDPOINT, type VegaGeminiEndpoint } from '@/lib/vega/vega-settings';

const ENDPOINT_LABELS = { vertex: 'Vertex AI', aistudio: 'AI Studio' } satisfies Record<VegaGeminiEndpoint, string>;

const INPUT_CLASS = 'oc-surface-elevated oc-raised oc-field w-full min-w-0 h-8 rounded-md bg-surface-elevated px-3 typography-ui-label text-foreground placeholder:text-muted-foreground focus:outline-none';

type TextKey = 'vegaVertexProject' | 'vegaVertexRegion' | 'vegaVoice';

/** Endpoint, project, region, model and a typed voice name: folded away, every one already has a working default. */
export const VegaAdvancedConnection: React.FC<{
    values: VegaSettingsValues;
    save: (patch: VegaSettingsValues) => Promise<unknown>;
    onEndpointSaved?: () => void;
}> = ({ values, save, onEndpointSaved }) => {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [drafts, setDrafts] = useState<Partial<Record<TextKey, string>>>({});
    const endpoint = values.vegaGeminiEndpoint ?? VEGA_DEFAULTS.geminiEndpoint;
    const model = values.vegaModel ?? VEGA_DEFAULTS.model;

    // A model one endpoint lacks fails setup on the other, so switching moves to the new endpoint's default.
    const changeEndpoint = (next: VegaGeminiEndpoint) => {
        const models: readonly string[] = VEGA_MODELS_BY_ENDPOINT[next];
        const saved = save(models.includes(model) ? { vegaGeminiEndpoint: next } : { vegaGeminiEndpoint: next, vegaModel: models[0] });
        // Without a saved key the server environment's key depends on the endpoint.
        void saved.then(onEndpointSaved);
    };

    const textField = (key: TextKey, label: string, info: string, placeholder: string) => (
        <SettingsStackedField label={label} info={info}>
            <input
                type="text"
                value={drafts[key] ?? values[key] ?? ''}
                onChange={(event) => setDrafts((current) => ({ ...current, [key]: event.target.value }))}
                onBlur={() => {
                    const value = drafts[key];
                    if (value !== undefined) void save({ [key]: value.trim() });
                }}
                placeholder={placeholder}
                aria-label={label}
                className={INPUT_CLASS}
            />
        </SettingsStackedField>
    );

    return (
        <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger className="w-fit justify-start gap-1 -ms-2 py-1 typography-ui-label text-muted-foreground hover:text-foreground">
                <Icon name={open ? 'arrow-down-s' : 'arrow-right-s'} className="size-4" />
                {t('settings.vega.advanced')}
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-3 pt-2">
                <SettingsStackedField label={t('settings.voice.page.vega.endpoint')} info={t('settings.voice.page.vega.endpointInfo')}>
                    <SettingsChipGroup
                        value={endpoint}
                        onChange={changeEndpoint}
                        aria-label={t('settings.voice.page.vega.endpoint')}
                        options={VEGA_GEMINI_ENDPOINTS.map((value) => ({ value, label: ENDPOINT_LABELS[value] }))}
                    />
                </SettingsStackedField>
                {endpoint === 'vertex' ? (
                    <>
                        {textField('vegaVertexProject', t('settings.voice.page.vega.vertexProject'), t('settings.voice.page.vega.vertexProjectInfo'), VEGA_DEFAULTS.vertexProject)}
                        {textField('vegaVertexRegion', t('settings.voice.page.vega.vertexRegion'), t('settings.voice.page.vega.vertexRegionInfo'), VEGA_DEFAULTS.vertexRegion)}
                    </>
                ) : null}
                <SettingsStackedField label={t('settings.voice.page.vega.model')} controlClassName="max-w-none flex-wrap">
                    <SettingsChipGroup
                        value={model}
                        onChange={(value) => void save({ vegaModel: value })}
                        className="[&>button]:h-auto [&>button]:whitespace-normal [&>button]:break-all"
                        aria-label={t('settings.voice.page.vega.model')}
                        options={VEGA_MODELS_BY_ENDPOINT[endpoint].map((value) => ({ value, label: value }))}
                    />
                </SettingsStackedField>
                {textField('vegaVoice', t('settings.vega.voice.custom'), t('settings.voice.page.vega.voiceInfo'), VEGA_DEFAULTS.voice)}
            </CollapsibleContent>
        </Collapsible>
    );
};

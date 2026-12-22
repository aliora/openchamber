import React, { useEffect, useRef, useState } from 'react';

import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { SettingsCardPill, type SettingsCardTone } from '@/components/sections/shared/SettingsCards';
import { toast } from '@/components/ui';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { previewVegaVoice, type VegaConfig } from '@/lib/vega/vega-config-api';
import type { VegaHostStatus } from '@/lib/vega/useVegaHostStatus';
import { VEGA_DEFAULTS, VEGA_LIVE_VOICES, type VegaBrainModel, type VegaVoiceEngineSetting } from '@/lib/vega/vega-settings';

// Columns follow the settings pane's own width, not the window's: the pane is narrow beside the sidebar on phones.
const CHOICE_GRID_CLASS = 'grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3';
const VOICE_GRID_CLASS = 'grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2';

/** A card picked like a radio button, as in the engine setup's CLI cards. */
const ChoiceCard: React.FC<{
    selected: boolean;
    onSelect: () => void;
    icon: IconName;
    title: string;
    description?: string;
    badge?: React.ReactNode;
    action?: React.ReactNode;
}> = ({ selected, onSelect, icon, title, description, badge, action }) => (
    <div
        className={cn(
            'relative flex min-w-0 flex-col gap-2 rounded-xl border p-4 transition-colors',
            selected ? 'border-[var(--primary-base)] bg-[var(--primary-base)]/10' : 'border-border hover:bg-[var(--interactive-hover)]',
        )}
    >
        <button type="button" role="radio" aria-checked={selected} onClick={onSelect} className="absolute inset-0 rounded-xl" aria-label={title} />
        <div className="pointer-events-none flex items-start justify-between gap-2">
            <span className="oc-tile-inset flex size-9 shrink-0 items-center justify-center rounded-[10px]">
                <Icon name={icon} className="size-4" />
            </span>
            <span className="flex items-center gap-1.5">
                {badge}
                <span className={cn('size-4 rounded-full border', selected ? 'border-[var(--primary-base)] bg-[var(--primary-base)]' : 'border-muted-foreground')} />
            </span>
        </div>
        <div className="pointer-events-none min-w-0">
            <div className="truncate text-sm font-semibold text-foreground">{title}</div>
            {description ? <div className="mt-0.5 typography-micro text-muted-foreground">{description}</div> : null}
        </div>
        {action ? <div className="relative mt-auto">{action}</div> : null}
    </div>
);

const ENGINES: { value: VegaVoiceEngineSetting; icon: IconName; title: I18nKey; description: I18nKey }[] = [
    { value: 'auto', icon: 'sparkling', title: 'settings.voice.page.vega.engineAuto', description: 'settings.vega.engine.autoDescription' },
    { value: 'gemini', icon: 'voiceprint', title: 'vega.engine.gemini', description: 'settings.vega.engine.geminiDescription' },
    { value: 'fallback', icon: 'shield-keyhole', title: 'vega.engine.fallback', description: 'settings.vega.engine.fallbackDescription' },
];

export const VegaEngineChoices: React.FC<{ value: VegaVoiceEngineSetting; onChange: (value: VegaVoiceEngineSetting) => void }> = ({ value, onChange }) => {
    const { t } = useI18n();
    return (
        <div role="radiogroup" aria-label={t('settings.voice.page.vega.engine')} className={CHOICE_GRID_CLASS}>
            {ENGINES.map((engine) => (
                <ChoiceCard
                    key={engine.value}
                    selected={value === engine.value}
                    onSelect={() => onChange(engine.value)}
                    icon={engine.icon}
                    title={t(engine.title)}
                    description={t(engine.description)}
                />
            ))}
        </div>
    );
};

// Model names are product names, so only the descriptions are translated.
const BRAIN_MODELS: { value: VegaBrainModel; icon: IconName; title: string; description: I18nKey }[] = [
    { value: 'opus', icon: 'brain', title: 'Opus', description: 'settings.vega.brain.opusDescription' },
    { value: 'sonnet', icon: 'flashlight', title: 'Sonnet', description: 'settings.vega.brain.sonnetDescription' },
];

export const VegaBrainModelChoices: React.FC<{ value: VegaBrainModel; onChange: (value: VegaBrainModel) => void }> = ({ value, onChange }) => {
    const { t } = useI18n();
    return (
        <div role="radiogroup" aria-label={t('settings.vega.section.brain')} className={CHOICE_GRID_CLASS}>
            {BRAIN_MODELS.map((model) => (
                <ChoiceCard
                    key={model.value}
                    selected={value === model.value}
                    onSelect={() => onChange(model.value)}
                    icon={model.icon}
                    title={model.title}
                    description={t(model.description)}
                />
            ))}
        </div>
    );
};

/** Plays one preview at a time and frees its object URL when it ends or the next one starts. */
const usePreviewPlayer = () => {
    const audio = useRef<HTMLAudioElement | null>(null);
    const [playing, setPlaying] = useState<string | null>(null);
    const [loading, setLoading] = useState<string | null>(null);

    const stop = () => {
        if (!audio.current) return;
        audio.current.pause();
        URL.revokeObjectURL(audio.current.src);
        audio.current = null;
        setPlaying(null);
    };
    useEffect(() => stop, []);

    const play = async (voice: string) => {
        stop();
        setLoading(voice);
        try {
            const element = new Audio(URL.createObjectURL(await previewVegaVoice(voice)));
            element.onended = stop;
            audio.current = element;
            setPlaying(voice);
            await element.play();
        } finally {
            setLoading(null);
        }
    };
    return { playing, loading, play, stop };
};

export const VegaVoiceChoices: React.FC<{ value: string; onChange: (voice: string) => void; canPreview: boolean }> = ({ value, onChange, canPreview }) => {
    const { t } = useI18n();
    const player = usePreviewPlayer();
    const listen = (voice: string) => {
        if (player.playing === voice) return player.stop();
        player.play(voice).catch((error) => toast.error(t('settings.vega.voice.previewFailed', { error: error instanceof Error ? error.message : String(error) })));
    };
    return (
        <div role="radiogroup" aria-label={t('settings.voice.page.vega.voice')} className={VOICE_GRID_CLASS}>
            {VEGA_LIVE_VOICES.map((voice) => (
                <ChoiceCard
                    key={voice.id}
                    selected={value === voice.id}
                    onSelect={() => onChange(voice.id)}
                    icon="mic"
                    title={voice.id}
                    description={t(voice.gender === 'female' ? 'settings.vega.voice.female' : 'settings.vega.voice.male')}
                    action={canPreview ? (
                        <button
                            type="button"
                            onClick={() => listen(voice.id)}
                            disabled={player.loading !== null}
                            className="inline-flex items-center gap-1 typography-micro text-muted-foreground hover:text-foreground disabled:opacity-50"
                        >
                            <Icon name={player.playing === voice.id ? 'stop' : 'play'} className="size-3.5" />
                            {player.loading === voice.id ? t('settings.vega.voice.loading') : t('settings.vega.voice.preview')}
                        </button>
                    ) : null}
                />
            ))}
        </div>
    );
};

const HOST_STATUS: Record<VegaHostStatus, { label: I18nKey; tone: SettingsCardTone }> = {
    checking: { label: 'settings.vega.host.checking', tone: 'neutral' },
    online: { label: 'settings.vega.host.online', tone: 'success' },
    offline: { label: 'settings.vega.host.offline', tone: 'error' },
};

export const VegaHostChoices: React.FC<{
    value: string;
    onChange: (hostId: string) => void;
    hosts: VegaConfig['hosts'];
    status: ReadonlyMap<string, VegaHostStatus>;
}> = ({ value, onChange, hosts, status }) => {
    const { t } = useI18n();
    const choices = [
        { id: VEGA_DEFAULTS.hostId, label: t('settings.vega.host.thisMachine'), url: undefined, state: 'online' as const },
        ...hosts.map((host) => ({ id: host.id, label: host.label, url: host.url, state: status.get(host.id) ?? ('checking' as const) })),
    ];
    const selected = choices.some((choice) => choice.id === value) ? value : VEGA_DEFAULTS.hostId;
    return (
        <div role="radiogroup" aria-label={t('settings.vega.section.host')} className={CHOICE_GRID_CLASS}>
            {choices.map((choice) => (
                <ChoiceCard
                    key={choice.id}
                    selected={selected === choice.id}
                    onSelect={() => onChange(choice.id)}
                    icon={choice.id === VEGA_DEFAULTS.hostId ? 'macbook' : 'server'}
                    title={choice.label}
                    description={choice.url ?? choice.id}
                    badge={<SettingsCardPill tone={HOST_STATUS[choice.state].tone}>{t(HOST_STATUS[choice.state].label)}</SettingsCardPill>}
                />
            ))}
        </div>
    );
};

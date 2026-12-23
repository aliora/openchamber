import { useEngineAccountCatalog } from './composer/state/useEngineAccountCatalog';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import React from 'react';
import { useChatColumnActions } from './chatColumnSession';
import { MobileModelButton } from './MobileModelButton';
import type { ModelMetadata } from '@/types';
import type { Message, Session } from '@/lib/opencode/model';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { MobileOverlayPanel } from '@/components/ui/MobileOverlayPanel';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Icon } from "@/components/icon/Icon";
import { Spinner } from "@/components/ui/spinner";
import { ArrowsMerge } from '@/components/icons/ArrowsMerge';
import type { IconName } from "@/components/icon/icons";
import { ModelPickerList, type ModelPickerEntry, type ModelPickerUnavailableProvider } from '@/components/model-picker/ModelPickerList';
import { EngineFixCommand } from '@/components/model-picker/EngineFixCommand';
import { useIsVSCodeRuntime } from '@/hooks/useRuntimeAPIs';
import { useDeviceInfo } from '@/lib/device';
import { mergeModelMetadataWithLiveModel } from '@/lib/modelMetadata';
import { getModelDisplayName as getSharedModelDisplayName } from '@/lib/modelDisplay';
import { formatCompactNumber } from '@/lib/numberFormat';
import { cn } from '@/lib/utils';
import { usePopupSideOnOpen } from '@/components/ui/popup-side';
import { matchesRankQuery } from '@/lib/search/fuzzySearch';
import { useContextStore } from '@/stores/contextStore';
import { useConfigStore, isStaleAutoSelection, selectKnownCatalogModel } from '@/stores/useConfigStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useSelectionStore } from '@/sync/selection-store';
import { useSessionMessagesSelector, useSessionRenderable, useSessionSelector } from '@/sync/sync-context';
import type { State } from '@/sync/types';
import { useSync } from '@/sync/use-sync';
import { useUIStore } from '@/stores/useUIStore';
import { useModelLists } from '@/hooks/useModelLists';
import { useIsTextTruncated } from '@/hooks/useIsTextTruncated';
import { getCycledPrimaryAgentName, type MobileControlsPanel } from './mobileControlsUtils';
import { getCurrentIntlLocale, isRightToLeft, useI18n } from '@/lib/i18n';
import { useOpenCodeReadiness } from '@/hooks/useOpenCodeReadiness';
import { eventMatchesShortcut, getEffectiveShortcutCombo, normalizeCombo } from '@/lib/shortcuts';
import { markStartupTrace } from '@/lib/startupTrace';
import { AUTO_MODEL_ID, AUTO_PROVIDER_ID, isAutoModel } from '@/lib/routing/autoModel';
import { selectAutoReady, useRoutingStore } from '@/stores/useRoutingStore';
import { useUnavailableProviders } from '@/stores/useEngineReadinessStore';
import { engineDefaultEffortFor, useEngineControlsStore } from '@/stores/useEngineControlsStore';
import { findHandoffProviders } from './engineHandoff';
import { EffortControl } from './composer/ui/EffortControl';
import { ComposerModelBadge } from './composer/ui/ComposerModelBadge';
import { EngineAccountMenu } from './composer/ui/EngineAccountMenu';
import { describeEffortLevel } from './composer/ui/controlOptionText';
import {
    areModelChoicesEqual,
    extractSessionRecordModelChoice,
    findLatestUserModelChoice,
    shouldPreserveManualModelOverride,
} from '@/lib/messages/userModelChoice';
import type { BtwSelection } from '@/stores/useBtwStore';
import { listModelVariantIds, type ModelVariantSource } from '@/lib/modelVariants';

type IconComponent = IconName;

type ProviderModel = Record<string, unknown> & { id?: string; name?: string };

type MobileVariantTarget = { providerId: string; modelId: string };

const buildModelRefKey = (providerID: string, modelID: string) => `${providerID}:${modelID}`;

const selectSessionRecordAgent = (session: Session | undefined): string | undefined => session?.agent?.trim() || undefined;
const selectLatestReplyModelChoice = (messages: Message[], state: State) => findLatestUserModelChoice(
    messages,
    (messageId) => state.part[messageId],
);
const MAX_INLINE_MOBILE_VARIANT_OPTIONS = 6;

interface CapabilityDefinition {
    key: 'tool_call' | 'reasoning';
    icon: IconComponent;
    label: string;
    isActive: (metadata?: ModelMetadata) => boolean;
}

const CAPABILITY_DEFINITIONS: CapabilityDefinition[] = [
    {
        key: 'tool_call',
        icon: "tools",
        label: 'Tool calling',
        isActive: (metadata) => metadata?.tool_call === true,
    },
    {
        key: 'reasoning',
        icon: "brain-ai-3",
        label: 'Reasoning',
        isActive: (metadata) => metadata?.reasoning === true,
    },
];

interface ModalityIconDefinition {
    icon: IconComponent;
    label: string;
}

type ModalityIcon = {
    key: string;
    icon: IconComponent;
    label: string;
};

type ModelApplyResult = 'applied' | 'provider-missing' | 'model-missing';

const MODALITY_ICON_MAP: Record<string, ModalityIconDefinition> = {
    text: { icon: "text", label: 'Text' },
    image: { icon: "file-image", label: 'Image' },
    video: { icon: "file-video", label: 'Video' },
    audio: { icon: "file-music", label: 'Audio' },
    pdf: { icon: "file-pdf", label: 'PDF' },
};

const normalizeModality = (value: string) => value.trim().toLowerCase();

const getModalityIcons = (metadata: ModelMetadata | undefined, direction: 'input' | 'output'): ModalityIcon[] => {
    const modalityList = direction === 'input' ? metadata?.modalities?.input : metadata?.modalities?.output;
    if (!Array.isArray(modalityList) || modalityList.length === 0) {
        return [];
    }

    const uniqueValues = Array.from(new Set(modalityList.map((item) => normalizeModality(item))));

    const result: ModalityIcon[] = [];
    for (const modality of uniqueValues) {
        const definition = MODALITY_ICON_MAP[modality];
        if (!definition) {
            continue;
        }
        result.push({
            key: modality,
            icon: definition.icon,
            label: definition.label,
        });
    }
    return result;
};

const formatUsdCurrency = (value: number) => new Intl.NumberFormat(getCurrentIntlLocale(), {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 4,
    minimumFractionDigits: 2,
}).format(value);

const formatKnowledgeDate = (value: Date) => new Intl.DateTimeFormat(getCurrentIntlLocale(), { month: 'short', year: 'numeric' }).format(value);

const formatReleaseDate = (value: Date) => new Intl.DateTimeFormat(getCurrentIntlLocale(), {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
}).format(value);


const IconBadge: React.FC<{ iconName: IconComponent; label: string }> = ({ iconName, label }) => (
    <span
        className="flex size-5 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground"
        title={label}
        aria-label={label}
        role="img"
    >
        <Icon name={iconName} className="size-3.5" />
    </span>
);

const formatTokens = (value?: number | null) => {
    if (typeof value !== 'number' || Number.isNaN(value) || value === 0) {
        return '—';
    }

    const formatted = formatCompactNumber(value);
    return formatted.endsWith('.0') ? formatted.slice(0, -2) : formatted;
};

const formatCost = (value?: number | null) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return '—';
    }

    return formatUsdCurrency(value);
};

const getCapabilityIcons = (metadata?: ModelMetadata) => {
    const result: { key: string; icon: IconComponent; label: string }[] = [];
    for (const definition of CAPABILITY_DEFINITIONS) {
        if (definition.isActive(metadata)) {
            result.push({ key: definition.key, icon: definition.icon, label: definition.label });
        }
    }
    return result;
};

const formatKnowledge = (knowledge?: string) => {
    if (!knowledge) {
        return '—';
    }

    const match = knowledge.match(/^(\d{4})-(\d{2})$/);
    if (match) {
        const year = Number.parseInt(match[1], 10);
        const monthIndex = Number.parseInt(match[2], 10) - 1;
        const knowledgeDate = new Date(Date.UTC(year, monthIndex, 1));
        if (!Number.isNaN(knowledgeDate.getTime())) {
            return formatKnowledgeDate(knowledgeDate);
        }
    }

    return knowledge;
};

const formatDate = (value?: string) => {
    if (!value) {
        return '—';
    }

    const parsedDate = new Date(value);
    if (Number.isNaN(parsedDate.getTime())) {
        return value;
    }

    return formatReleaseDate(parsedDate);
};

type ModelControlsProps = {
    className?: string;
    mobilePanel?: MobileControlsPanel;
    onMobilePanelChange?: (panel: MobileControlsPanel) => void;
    /** Offers "Run on several models" at the top of the desktop model picker. */
    onRunInParallel?: () => void;
    /** The pickers double as the column's working status (ComposerModelBadge). */
    statusBadge?: boolean;
} & (
    | { selection?: never; sessionId?: never; agentSelectable?: never }
    | {
        selection: BtwSelection;
        sessionId: string | null;
        /** Offers the agent picker and saves the pick for `sessionId` (a chat pinned in the side panel). */
        agentSelectable?: boolean;
    }
);

/** Beside "Loading" the shared spinner; beside "Unavailable", an error, a still warning. */
const ReadinessMark: React.FC<{ unavailable: boolean; className: string }> = ({ unavailable, className }) => (
    unavailable ? <Icon name="error-warning" className={className} /> : <Spinner className={className} />
);

export const ModelControls: React.FC<ModelControlsProps> = ({
    className,
    mobilePanel,
    onMobilePanelChange,
    onRunInParallel,
    statusBadge = false,
    selection,
    sessionId: controlledSessionId,
    agentSelectable = false,
}) => {
    const { t } = useI18n();
    const { focusInput: focusColumnInput } = useChatColumnActions();
    const { isReady, isUnavailable } = useOpenCodeReadiness();
    const readinessLabel = isUnavailable ? t('common.unavailable') : t('common.loading');
    const baseProviders = useConfigStore((state) => state.providers);
    const currentProviderId = useConfigStore((state) => selection ? selection.model?.providerId ?? '' : state.currentProviderId);
    const currentModelId = useConfigStore((state) => selection ? selection.model?.modelId ?? '' : state.currentModelId);
    const currentSessionId = useSessionUIStore((s) => selection ? null : s.currentSessionId);
    const directory = useDirectoryStore((state) => state.currentDirectory);
    const accountPickerOpen = useUIStore((state) => state.isModelSelectorOpen);
    const accountCatalog = useEngineAccountCatalog(currentProviderId, directory, accountPickerOpen);
    const scopedCatalog = accountCatalog?.catalog;
    const providers = React.useMemo(() => scopedCatalog ? scopedCatalog.providers
        .filter((provider) => provider.activation !== 'disabled')
        .map((provider) => ({ ...provider, models: scopedCatalog.models.filter((model) => model.enabled && model.providerID === provider.id) }))
        .filter((provider) => provider.models.length > 0) : baseProviders, [scopedCatalog, baseProviders]);

    // On a server with engines, the effort menus mark the engine's default
    // level instead of offering "Default" (see EffortControl).
    const engineCatalog = useEngineControlsStore((state) => state.catalog);
    const effectiveCurrentVariant = useConfigStore((state) => state.currentVariant);
    const currentVariantSelection = useConfigStore((state) => state.currentVariantSelection);
    // What the picker shows is what the next send carries: an explicit choice
    // when there is one, "Default" when "Default" was picked, and otherwise the
    // inherited effort — showing "Default" while an inherited effort is in
    // force is how a switch away from it looks like it did not stick.
    let currentVariant = currentVariantSelection.override === null
        ? undefined
        : currentVariantSelection.override ?? effectiveCurrentVariant;
    if (selection) currentVariant = selection.variant ?? undefined;
    const currentAgentName = useConfigStore((state) => selection ? selection.agent : state.currentAgentName);
    const settingsDefaultModel = useConfigStore((state) => state.settingsDefaultModel);
    const getDefaultVariantForModel = useConfigStore((state) => state.getDefaultVariantForModel);
    const settingsDefaultVariant = useConfigStore((state) => state.settingsDefaultVariant);
    const defaultsLoaded = useConfigStore((state) => state.settingsDefaultsLoaded);
    const agentsResolved = useConfigStore((state) => state.agentsLoaded);
    const providersResolved = useConfigStore((state) => state.providersLoaded);
    const modelSelectionReady = Boolean(currentModelId) || (selection ? isReady : defaultsLoaded && providersResolved && agentsResolved);
    const setProvider = useConfigStore((state) => state.setProvider);
    const setModel = useConfigStore((state) => state.setModel);
    const setCurrentVariant = useConfigStore((state) => state.setCurrentVariant);
    const setCurrentVariantOverride = useConfigStore((state) => state.setCurrentVariantOverride);
    const getCurrentModelVariants = useConfigStore((state) => state.getCurrentModelVariants);
    const setAgent = useConfigStore((state) => state.setAgent);
    const getCurrentProvider = useConfigStore((state) => state.getCurrentProvider);
    const getModelMetadata = useConfigStore((state) => state.getModelMetadata);
    const getVisibleAgents = useConfigStore((state) => state.getVisibleAgents);

    // Use visible agents (excludes hidden internal agents)
    const agents = getVisibleAgents();
    const primaryAgents = React.useMemo(() => agents.filter((agent) => agent.mode === 'primary'), [agents]);
    const tracedReadyRef = React.useRef(false);

    React.useEffect(() => {
        if (selection || tracedReadyRef.current || !isReady) return;
        tracedReadyRef.current = true;
        markStartupTrace('ModelControls:ready', {
            providers: providers.length,
            agents: agents.length,
            currentProviderId,
            currentModelId,
            currentAgentName,
        });
    }, [agents.length, currentAgentName, currentModelId, currentProviderId, isReady, providers.length, selection]);

    // Controlled selections never restore from the main session or its history.
    const getDirectoryForSession = useSessionUIStore((s) => s.getDirectoryForSession);
    const sync = useSync();

    const getSessionModelSelection = useSelectionStore((state) => state.getSessionModelSelection);
    const saveSessionModelSelection = useSelectionStore((state) => state.saveSessionModelSelection);
    const saveSessionAgentSelection = useSelectionStore((state) => state.saveSessionAgentSelection);
    const saveAgentModelForSession = useSelectionStore((state) => state.saveAgentModelForSession);
    const getAgentModelForSession = useSelectionStore((state) => state.getAgentModelForSession);
    const saveAgentModelVariantForSession = useSelectionStore((state) => state.saveAgentModelVariantForSession);
    const getAgentModelVariantForSession = useSelectionStore((state) => state.getAgentModelVariantForSession);

    const contextHydrated = useContextStore((state) => state.hasHydrated);

    const sessionSavedAgentName = useSelectionStore((state) =>
        currentSessionId ? state.sessionAgentSelections.get(currentSessionId) ?? null : null
    );

    const stickySessionAgentRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!currentSessionId) {
            stickySessionAgentRef.current = null;
            return;
        }
        if (sessionSavedAgentName) {
            stickySessionAgentRef.current = sessionSavedAgentName;
        }
    }, [currentSessionId, sessionSavedAgentName]);

    const stickySessionAgentName = currentSessionId ? stickySessionAgentRef.current : null;

    // Prefer per-session selection over global config to avoid flicker during server-driven mode switches.
    const uiAgentName = currentSessionId
        ? (sessionSavedAgentName || stickySessionAgentName || currentAgentName)
        : currentAgentName;
    // Display only, like `knownCurrentModel`: while this directory's agents
    // are still arriving, show the chosen (or default) agent as another
    // catalog knows it instead of "Select agent".

    const toggleFavoriteModel = useUIStore((state) => state.toggleFavoriteModel);
    const reorderFavoriteModel = useUIStore((state) => state.reorderFavoriteModel);
    const providerOrder = useUIStore((state) => state.providerOrder);
    const setProviderOrder = useUIStore((state) => state.setProviderOrder);
    const isFavoriteModel = useUIStore((state) => state.isFavoriteModel);
    const addRecentModel = useUIStore((state) => state.addRecentModel);
    const setLastSelectedModel = useUIStore((state) => state.setLastSelectedModel);
    const addRecentAgent = useUIStore((state) => state.addRecentAgent);
    const addRecentEffort = useUIStore((state) => state.addRecentEffort);
    const setLastSelectedVariant = useUIStore((state) => state.setLastSelectedVariant);
    const globalModelSelectorOpen = useUIStore((state) => !selection && state.isModelSelectorOpen);
    const [localModelSelectorOpen, setLocalModelSelectorOpen] = React.useState(false);
    const isModelSelectorOpen = selection ? localModelSelectorOpen : globalModelSelectorOpen;
    const setModelSelectorOpen = useUIStore((state) => state.setModelSelectorOpen);
    const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
    const setSettingsPage = useUIStore((state) => state.setSettingsPage);
    const hiddenModels = useUIStore((state) => state.hiddenModels);
    const cycleAgentShortcutOverride = useUIStore((state) => state.shortcutOverrides.cycle_agent);
    const cycleAgentShortcut = React.useMemo(() => (
        getEffectiveShortcutCombo('cycle_agent', cycleAgentShortcutOverride ? { cycle_agent: cycleAgentShortcutOverride } : undefined)
    ), [cycleAgentShortcutOverride]);

    const { favoriteModelsList, recentModelsList } = useModelLists();
    // Auto routing: the server resolves `openchamber/auto` into a real model per
    // send. Offered only while the server says it can honour it, in the main
    // composer and in controlled selections (BTW) alike.
    const autoReady = useRoutingStore(selectAutoReady);
    const autoEntry = React.useMemo<ModelPickerEntry | null>(() => (autoReady
        ? { providerID: AUTO_PROVIDER_ID, modelID: AUTO_MODEL_ID, model: { id: AUTO_MODEL_ID, name: t('chat.modelControls.autoModel') } }
        : null), [autoReady, t]);
    const isAutoSelected = isAutoModel(currentProviderId, currentModelId);

    const { isMobile: deviceIsMobile } = useDeviceInfo();
    // The composer decides whether it renders the mobile layout from the UI
    // store (the Capacitor shell forces it true even on tablets/iPad, where
    // useDeviceInfo classifies the wide screen as non-mobile). The bottom-sheet
    // panels must follow the SAME source: with the device flag alone, tapping
    // the model/agent chip on an iPad set the panel state while the sheet
    // itself rendered null.
    const uiIsMobile = useUIStore((state) => state.isMobile);
    const isMobile = deviceIsMobile || uiIsMobile;
    const isVSCodeRuntime = useIsVSCodeRuntime();
    // Only use mobile panels on actual mobile devices, VSCode uses desktop dropdowns
    const isCompact = isMobile;
    const [localMobilePanel, setLocalMobilePanel] = React.useState<MobileControlsPanel>(null);
    const usingExternalMobilePanel = mobilePanel !== undefined && typeof onMobilePanelChange === 'function';
    const activeMobilePanel = usingExternalMobilePanel ? mobilePanel : localMobilePanel;
    const setActiveMobilePanel = usingExternalMobilePanel ? onMobilePanelChange : setLocalMobilePanel;
    const [mobileTooltipOpen, setMobileTooltipOpen] = React.useState<'model' | null>(null);
    const [mobileModelQuery, setMobileModelQuery] = React.useState('');
    const [expandedMobileModelKey, setExpandedMobileModelKey] = React.useState<string | null>(null);
    const [mobileVariantTarget, setMobileVariantTarget] = React.useState<MobileVariantTarget | null>(null);
    const manualVariantSelectionRef = React.useRef(false);
    const closeMobilePanel = React.useCallback(() => setActiveMobilePanel(null), [setActiveMobilePanel]);
    const closeMobileTooltip = React.useCallback(() => setMobileTooltipOpen(null), []);
    const longPressTimerRef = React.useRef<NodeJS.Timeout | undefined>(undefined);
    const [expandedMobileProviders, setExpandedMobileProviders] = React.useState<Set<string>>(() => {
        const initial = new Set<string>();
        if (currentProviderId) {
            initial.add(currentProviderId);
        }
        return initial;
    });
    // Use global state for model selector (allows Ctrl+M shortcut)
    const agentMenuOpen = isModelSelectorOpen;
    // The model menu opens upward from the composer, and downward only when
    // the composer sits too close to the top to fit it.
    const modelTriggerRef = React.useRef<HTMLDivElement>(null);
    const modelMenuSide = usePopupSideOnOpen(agentMenuOpen, modelTriggerRef, 'top');
    const setAgentMenuOpen = selection ? setLocalModelSelectorOpen : setModelSelectorOpen;
    // Engines whose CLI is missing or signed out stay listed, greyed out, with
    // the reason and, when the server sends one, the command that fixes it.
    const baseUnavailableEngines = useUnavailableProviders(isCompact ? activeMobilePanel === 'model' : agentMenuOpen);
    const unavailableEngines = React.useMemo(() => {
        const readiness = accountCatalog?.readiness;
        if (!readiness) return baseUnavailableEngines;
        const result = new Map(baseUnavailableEngines);
        for (const providerId of readiness.ready) result.delete(providerId);
        for (const [providerId, unavailable] of readiness.unavailable) result.set(providerId, unavailable);
        return result;
    }, [accountCatalog, baseUnavailableEngines]);
    const unavailableProviders = React.useMemo(() => {
        const result = new Map<string, ModelPickerUnavailableProvider>();
        for (const [providerID, { reason, fixCommand }] of unavailableEngines) {
            result.set(providerID, {
                hint: reason === 'catalog-error' ? t('chat.modelControls.engine.catalogError') : reason === 'not-installed'
                    ? t('chat.modelControls.engine.notInstalled')
                    : t('chat.modelControls.engine.signInNeeded'),
                fixCommand,
            });
        }
        return result;
    }, [t, unavailableEngines]);
    const openAddProviderSettings = React.useCallback(() => {
        setSettingsPage('providers');
        setSettingsDialogOpen(true);
        setAgentMenuOpen(false);
        closeMobilePanel();
    }, [setSettingsPage, setSettingsDialogOpen, setAgentMenuOpen, closeMobilePanel]);
    const [desktopModelQuery, setDesktopModelQuery] = React.useState('');
    const keyboardOwnsModelSelectionRef = React.useRef(false);
    const lastModelPointerPositionRef = React.useRef<{ x: number; y: number } | null>(null);
    const activeModelPickerEntryRef = React.useRef<ModelPickerEntry | undefined>(undefined);
    const [pendingThinkingVariants, setPendingThinkingVariants] = React.useState<Map<string, string | undefined>>(new Map());
    const [adjustedThinkingModels, setAdjustedThinkingModels] = React.useState<Set<string>>(new Set());
    const [modelPickerRenderVersion, setModelPickerRenderVersion] = React.useState(0);

    React.useEffect(() => {
        if (activeMobilePanel === 'model') {
            setExpandedMobileProviders(() => {
                const initial = new Set<string>();
                if (currentProviderId) {
                    initial.add(currentProviderId);
                }
                return initial;
            });
        }
    }, [activeMobilePanel, currentProviderId]);

    React.useEffect(() => {
        if (activeMobilePanel === null) {
            setExpandedMobileModelKey(null);
        }
        if (activeMobilePanel !== 'variant') {
            setMobileVariantTarget(null);
        }
    }, [activeMobilePanel]);

    React.useEffect(() => {
        if (activeMobilePanel !== 'model') {
            setMobileModelQuery('');
            setExpandedMobileModelKey(null);
        }
    }, [activeMobilePanel]);

    // Handle model selector close behavior (separate from agent selector)
    const prevModelSelectorOpenRef = React.useRef(isModelSelectorOpen);
    React.useEffect(() => {
        const wasOpen = prevModelSelectorOpenRef.current;
        prevModelSelectorOpenRef.current = isModelSelectorOpen;

        if (!isModelSelectorOpen) {
            setDesktopModelQuery('');
            keyboardOwnsModelSelectionRef.current = false;
            lastModelPointerPositionRef.current = null;
            setPendingThinkingVariants(new Map());
            setAdjustedThinkingModels(new Set());

            // Restore focus to chat input when model selector closes
            if (wasOpen && !isCompact) {
                requestAnimationFrame(focusColumnInput);
            }
        }
    }, [focusColumnInput, isModelSelectorOpen, isCompact]);

    React.useEffect(() => {
        if (!selection && !isCompact) {
            requestAnimationFrame(focusColumnInput);
        }
    }, [focusColumnInput, isCompact, selection]);

    const sizeVariant: 'mobile' | 'vscode' | 'default' = isMobile ? 'mobile' : isVSCodeRuntime ? 'vscode' : 'default';
    const buttonHeight = sizeVariant === 'mobile' ? 'h-9' : sizeVariant === 'vscode' ? 'h-6' : 'h-8';
    const controlIconSize = sizeVariant === 'mobile' ? 'size-5' : sizeVariant === 'vscode' ? 'size-4' : 'size-4';
    const providerLogoSize = sizeVariant === 'mobile' ? 'size-[21px]' : 'size-[17px]';
    const controlTextSize = isCompact ? 'typography-micro' : 'typography-meta';
    const inlineGapClass = sizeVariant === 'mobile' ? 'gap-x-1' : sizeVariant === 'vscode' ? 'gap-x-2' : 'gap-x-3';

    const currentProvider = providers.find((provider) => provider.id === currentProviderId) ?? getCurrentProvider();
    const models = Array.isArray(currentProvider?.models) ? currentProvider.models : [];

    const visibleProviders = React.useMemo(() => {
        const result: typeof providers = [];
        for (const provider of providers) {
            const providerModels = Array.isArray(provider.models) ? provider.models : [];
            const visibleModels = providerModels.filter((model: ProviderModel) => {
                const modelId = typeof model?.id === 'string' ? model.id : '';
                return !hiddenModels.some(
                    (item) => item.providerID === String(provider.id) && item.modelID === modelId
                );
            });
            if (visibleModels.length > 0) {
                result.push({ ...provider, models: visibleModels });
            }
        }
        return result;
    }, [providers, hiddenModels]);

    const matchesModelSearch = React.useCallback(
        (candidate: string, query: string) => matchesRankQuery([candidate], query),
        [],
    );

    const currentModelForMetadata = currentModelId
        ? models.find((model: ProviderModel) => model.id === currentModelId)
        : undefined;
    // Display only: a directory OpenCode is still starting lists part of its
    // catalog for a second or two, so the name and efforts another catalog
    // knows for this model stay on screen. Everything that decides or
    // validates the selection keeps reading the active catalog.
    const knownCurrentModel = useConfigStore((state) => (
        currentModelForMetadata ? undefined : selectKnownCatalogModel(state, currentProviderId, currentModelId)
    ));
    const displayCurrentModel = currentModelForMetadata ?? knownCurrentModel;
    const currentMetadata = currentProviderId && currentModelId && currentModelForMetadata
        ? mergeModelMetadataWithLiveModel(currentProviderId, currentModelForMetadata, getModelMetadata(currentProviderId, currentModelId))
        : currentProviderId && currentModelId
            ? getModelMetadata(currentProviderId, currentModelId)
            : undefined;
    const localizeMetaLabel = React.useCallback((label: string) => {
        if (label === 'Tool calling') return t('chat.modelControls.capability.toolCalling');
        if (label === 'Reasoning') return t('chat.modelControls.capability.reasoning');
        if (label === 'Text') return t('chat.modelControls.modality.text');
        if (label === 'Image') return t('chat.modelControls.modality.image');
        if (label === 'Video') return t('chat.modelControls.modality.video');
        if (label === 'Audio') return t('chat.modelControls.modality.audio');
        if (label === 'PDF') return t('chat.modelControls.modality.pdf');
        return label;
    }, [t]);

    const currentCapabilityIcons = React.useMemo(
        () => getCapabilityIcons(currentMetadata).map((icon) => ({ ...icon, label: localizeMetaLabel(icon.label) })),
        [currentMetadata, localizeMetaLabel],
    );
    const inputModalityIcons = React.useMemo(
        () => getModalityIcons(currentMetadata, 'input').map((icon) => ({ ...icon, label: localizeMetaLabel(icon.label) })),
        [currentMetadata, localizeMetaLabel],
    );
    const outputModalityIcons = React.useMemo(
        () => getModalityIcons(currentMetadata, 'output').map((icon) => ({ ...icon, label: localizeMetaLabel(icon.label) })),
        [currentMetadata, localizeMetaLabel],
    );

    // Compute from current model each render to avoid stale variants
    // in draft/session transitions.
    // `getCurrentModelVariants()` builds a new array each call. The effort
    // effect below depends on this list, and a fresh identity on every store
    // tick (a form event, a status ping) re-ran it and briefly re-applied the
    // inherited effort over the user's pick — the picker flickered. Keyed on
    // the content so identity only changes when the variants do.
    const rawAvailableVariants = selection
        ? listModelVariantIds(currentProvider?.models.find((model) => model.id === currentModelId)?.variants)
        : getCurrentModelVariants();
    const availableVariantsKey = rawAvailableVariants.join('\u0000');
    const availableVariants = React.useMemo(
        () => (availableVariantsKey ? availableVariantsKey.split('\u0000') : []),
        [availableVariantsKey],
    );
    const displayVariants = React.useMemo(
        () => (availableVariants.length > 0 || !knownCurrentModel
            ? availableVariants
            : listModelVariantIds(knownCurrentModel.variants)),
        [availableVariants, knownCurrentModel],
    );
    const hasVariants = displayVariants.length > 0;
    const engineDefaultEffort = engineDefaultEffortFor(engineCatalog, currentProviderId, displayVariants);
    // The label of an effort level, or of "Default" when none is in force.
    const effortLabel = (level: string | undefined) => (level ? describeEffortLevel(t, level).label : t('chat.modelControls.default'));

    const costRows = [
        { label: 'Input', value: formatCost(currentMetadata?.cost?.input) },
        { label: 'Output', value: formatCost(currentMetadata?.cost?.output) },
        { label: 'Cache read', value: formatCost(currentMetadata?.cost?.cache_read) },
        { label: 'Cache write', value: formatCost(currentMetadata?.cost?.cache_write) },
    ];

    const limitRows = [
        { label: 'Context', value: formatTokens(currentMetadata?.limit?.context) },
        { label: 'Output', value: formatTokens(currentMetadata?.limit?.output) },
    ];

    const prevAgentNameRef = React.useRef<string | undefined>(undefined);
    const latestLoadedUserChoiceRestoreRef = React.useRef<string | null>(null);
    const restoredSessionSelectionRef = React.useRef<string | null>(null);

    const currentSessionDirectory = currentSessionId ? getDirectoryForSession(currentSessionId) : undefined;
    const hasRenderableCurrentSessionSnapshot = useSessionRenderable(
        currentSessionId ?? '',
        currentSessionDirectory ?? undefined,
    );
    // OpenCode 2 keeps the selection on the session record itself (`model`
    // with its variant, and `agent`), and that is what the next prompt runs
    // on, so it is the authority when a session opens. The last assistant
    // reply is the fallback for a record that has no model yet. The record's
    // agent is followed by its own effect below, so a choice carries an agent
    // only when the record has none.
    // Both are read as derived choices: the record and the message list are
    // replaced on every streamed step while the choice stays the same.
    const sessionRecordAgent = useSessionSelector(
        currentSessionId ?? undefined,
        currentSessionDirectory ?? undefined,
        selectSessionRecordAgent,
    );
    const sessionRecordChoice = useSessionSelector(
        currentSessionId ?? undefined,
        currentSessionDirectory ?? undefined,
        extractSessionRecordModelChoice,
        areModelChoicesEqual,
    );
    const latestReplyChoice = useSessionMessagesSelector(
        currentSessionId ?? '',
        currentSessionDirectory ?? undefined,
        selectLatestReplyModelChoice,
        areModelChoicesEqual,
        // The choice is read from the reply's parts, which can load after it.
        true,
    );
    const handoffProviders = React.useMemo(
        () => findHandoffProviders(engineCatalog, latestReplyChoice?.providerID, Boolean(latestReplyChoice)),
        [engineCatalog, latestReplyChoice],
    );
    const renderHandoffBadge = (providerID: string) => (handoffProviders.has(providerID) ? (
        <span
            className="typography-micro flex-shrink-0 rounded border border-border/60 px-1 text-muted-foreground"
            title={t('chat.modelControls.engine.handoffHint')}
        >
            {t('chat.modelControls.engine.handoff')}
        </span>
    ) : null);
    const latestLoadedUserChoice = React.useMemo(() => {
        if (selection) return null;
        if (sessionRecordChoice) return sessionRecordChoice;
        return latestReplyChoice && sessionRecordAgent ? { ...latestReplyChoice, agent: undefined } : latestReplyChoice;
    }, [latestReplyChoice, selection, sessionRecordAgent, sessionRecordChoice]);

    const tryApplyModelSelection = React.useCallback(
        (providerId: string, modelId: string, agentName?: string): ModelApplyResult => {
            if (selection) {
                if (controlledSessionId) {
                    saveSessionModelSelection(controlledSessionId, providerId, modelId);
                    if (selection.agent) saveAgentModelForSession(controlledSessionId, selection.agent, providerId, modelId);
                }
                return 'applied';
            }
            if (!providerId || !modelId) {
                return 'model-missing';
            }

            const isAuto = isAutoModel(providerId, modelId);
            if (isAuto && !selectAutoReady(useRoutingStore.getState())) {
                return 'provider-missing';
            }
            const provider = providers.find(p => p.id === providerId);
            if (!provider && !isAuto) {
                return 'provider-missing';
            }

            const providerModels = Array.isArray(provider?.models) ? provider.models : [];
            const modelExists = isAuto || providerModels.find((m: ProviderModel) => m.id === modelId);
            if (!modelExists) {
                return 'model-missing';
            }

            const providerMatches = currentProviderId === providerId;
            const modelMatches = currentModelId === modelId;
            if (providerMatches && modelMatches) {
                return 'applied';
            }

            setProvider(providerId);
            setModel(modelId);

            if (currentSessionId) {
                saveSessionModelSelection(currentSessionId, providerId, modelId);
                if (agentName) {
                    saveAgentModelForSession(currentSessionId, agentName, providerId, modelId);
                }
            }

            return 'applied';
        },
        [providers, currentProviderId, currentModelId, setProvider, setModel, currentSessionId, saveAgentModelForSession, saveSessionModelSelection, controlledSessionId, selection],
    );

    const getModelVariantOptions = React.useCallback((providerId: string, modelId: string) => {
        const provider = providers.find((entry) => entry.id === providerId);
        // SAFETY: the catalog model's `variants` is v2's `{ id, settings }[]`
        // (or the v1 keyed object on an older record); only the ids are read.
        const model = provider?.models.find((entry) => entry.id === modelId) as { variants?: ModelVariantSource } | undefined;
        return listModelVariantIds(model?.variants);
    }, [providers]);

    const resolveInheritedVariantForModel = React.useCallback((providerId: string, modelId: string, agentName?: string | null) => {
        const variantOptions = getModelVariantOptions(providerId, modelId);
        if (variantOptions.length === 0) return undefined;

        let currentInherited: string | undefined;
        if (currentProviderId === providerId && currentModelId === modelId) {
            currentInherited = currentVariantSelection.inherited
                ?? (currentVariantSelection.override === null || currentVariantSelection.override === undefined
                    ? effectiveCurrentVariant
                    : undefined);
        }

        const effectiveAgentName = agentName ?? uiAgentName ?? currentAgentName;
        const agent = effectiveAgentName ? agents.find((candidate) => candidate.name === effectiveAgentName) : undefined;
        const agentVariant = (
            agent?.model?.providerID === providerId
            && agent.model.id === modelId
        ) ? agent.model?.variant : undefined;
        const configuredVariant = getDefaultVariantForModel(providerId, modelId);
        const candidates = currentSessionId
            ? [agentVariant, configuredVariant, currentInherited]
            : [currentInherited, agentVariant, configuredVariant];
        return candidates.find((candidate) => candidate !== undefined && variantOptions.includes(candidate));
    }, [agents, currentAgentName, currentModelId, currentProviderId, currentSessionId, currentVariantSelection, effectiveCurrentVariant, getDefaultVariantForModel, getModelVariantOptions, uiAgentName]);

    /**
     * The session's recorded choice for this model, in the selection store's
     * three states: an effort name, `null` for an explicit "Default", and
     * `undefined` for no choice at all. Collapsing `null` into `undefined` here
     * would hand a real "Default" back to the callers as "nothing chosen", and
     * they would re-record it as a choice on the next write.
     */
    const resolveModelVariantSelection = React.useCallback((providerId: string, modelId: string): string | null | undefined => {
        const variantOptions = getModelVariantOptions(providerId, modelId);
        if (variantOptions.length === 0) {
            return undefined;
        }

        const effectiveAgentName = uiAgentName || currentAgentName;
        const selectionSessionId = selection ? controlledSessionId : currentSessionId;
        if (selectionSessionId && effectiveAgentName) {
            const savedVariant = getAgentModelVariantForSession(selectionSessionId, effectiveAgentName, providerId, modelId);
            // An explicit "Default" is a choice: it stops the fallbacks below.
            if (savedVariant === null) {
                return null;
            }
            if (savedVariant && variantOptions.includes(savedVariant)) {
                return savedVariant;
            }
        }

        if (currentProviderId === providerId && currentModelId === modelId && currentVariant && variantOptions.includes(currentVariant)) {
            return currentVariant;
        }

        return undefined;
    }, [
        currentAgentName,
        currentModelId,
        currentProviderId,
        currentSessionId,
        currentVariant,
        getAgentModelVariantForSession,
        getModelVariantOptions,
        uiAgentName,
        controlledSessionId,
        selection,
    ]);

    const resolveLiveAgentName = React.useCallback(() => {
        if (selection) return selection.agent;
        const liveConfigAgentName = useConfigStore.getState().currentAgentName;
        if (currentSessionId) {
            return useSelectionStore.getState().getSessionAgentSelection(currentSessionId)
                || stickySessionAgentRef.current
                || liveConfigAgentName
                || currentAgentName;
        }
        return liveConfigAgentName || currentAgentName;
    }, [currentAgentName, currentSessionId, selection]);

    /**
     * Records `variant` as this session's effort for the model, in the same
     * three states the selection store defines: an effort name, `null` for an
     * explicit "Default", `undefined` for no choice so the inherited effort
     * applies. Callers decide which one they mean — the picker turns its own
     * "Default" into `null`, while restore paths pass `undefined` through when
     * they found nothing, because "the history carries no effort" is not the
     * user having chosen "Default".
     */
    const commitVariantSelectionForModel = React.useCallback((providerId: string, modelId: string, variant: string | null | undefined, agentNameOverride?: string | null) => {
        if (selection) {
            if (controlledSessionId && selection.agent) {
                saveAgentModelVariantForSession(controlledSessionId, selection.agent, providerId, modelId, variant);
            }
            return;
        }
        const variantOptions = getModelVariantOptions(providerId, modelId);
        if (variantOptions.length === 0) {
            manualVariantSelectionRef.current = false;
            setCurrentVariant(undefined);
            return;
        }

        manualVariantSelectionRef.current = true;
        setCurrentVariantOverride(
            variant,
            resolveInheritedVariantForModel(providerId, modelId, agentNameOverride),
        );
        addRecentEffort(providerId, modelId, variant ?? undefined);
        setLastSelectedVariant(variant ?? undefined);

        const effectiveAgentName = agentNameOverride ?? resolveLiveAgentName();
        if (currentSessionId && effectiveAgentName) {
            saveAgentModelVariantForSession(currentSessionId, effectiveAgentName, providerId, modelId, variant);
        }
    }, [
        addRecentEffort,
        setLastSelectedVariant,
        currentSessionId,
        getModelVariantOptions,
        resolveInheritedVariantForModel,
        resolveLiveAgentName,
        saveAgentModelVariantForSession,
        setCurrentVariant,
        setCurrentVariantOverride,
        controlledSessionId,
        selection,
    ]);

    const applyModelSelectionWithVariant = React.useCallback((providerId: string, modelId: string, variant: string | null | undefined, agentNameOverride?: string | null) => {
        const effectiveAgentName = agentNameOverride ?? resolveLiveAgentName() ?? undefined;
        const result = tryApplyModelSelection(providerId, modelId, effectiveAgentName);
        if (result !== 'applied') {
            return result;
        }

        if (!selection) addRecentModel(providerId, modelId);
        commitVariantSelectionForModel(providerId, modelId, variant, effectiveAgentName);
        return 'applied';
    }, [addRecentModel, commitVariantSelectionForModel, resolveLiveAgentName, tryApplyModelSelection, selection]);

    // Every agent switch lands on the session record (`session.agent.selected`),
    // whoever made it: this composer's send, another client, a plugin. A switch
    // the composer has not followed yet is newer than anything picked here, so
    // the picker takes it. An unchanged record leaves a pick made after it in
    // place, across reopen and reload too. The model is not part of a switch:
    // the session keeps running on its own, so the model shown (Auto included)
    // stays as it is; a model switch is followed by the restore below.
    React.useEffect(() => {
        if (!currentSessionId || !contextHydrated || !sessionRecordAgent) return;
        if (!useSelectionStore.getState().followSessionAgent(currentSessionId, sessionRecordAgent)) return;
        if (useConfigStore.getState().currentAgentName === sessionRecordAgent) return;
        // The model this session last used with that agent is not what it
        // runs on now, so the agent-change effect must not bring it back.
        prevAgentNameRef.current = sessionRecordAgent;
        setAgent(sessionRecordAgent, { keepModel: true });
    }, [contextHydrated, currentSessionId, sessionRecordAgent, setAgent]);

    React.useEffect(() => {
        if (!currentSessionId) {
            latestLoadedUserChoiceRestoreRef.current = null;
            return;
        }

        // The session record needs no loaded transcript; a message-derived
        // choice does, so a partial snapshot is never treated as authoritative.
        const snapshotReady = hasRenderableCurrentSessionSnapshot || Boolean(sessionRecordChoice);
        if (!contextHydrated || providers.length === 0 || !snapshotReady || !latestLoadedUserChoice?.providerID || !latestLoadedUserChoice.modelID) {
            return;
        }

        const restoreKey = [
            currentSessionId,
            latestLoadedUserChoice.id,
            latestLoadedUserChoice.agent ?? sessionRecordAgent ?? '',
            latestLoadedUserChoice.providerID,
            latestLoadedUserChoice.modelID,
            latestLoadedUserChoice.variant ?? '',
        ].join('|');

        if (latestLoadedUserChoiceRestoreRef.current === restoreKey) {
            return;
        }

        // Without an agent in the choice, the session's agent is whatever the
        // composer holds for it now: the record's, once followed, or a pick
        // made after it.
        const restoreAgentName = latestLoadedUserChoice.agent || resolveLiveAgentName() || undefined;

        // The record's model follows the agent's rule: one the composer has
        // not reconciled with yet is a newer switch (another client, a plugin)
        // and outranks a model or effort picked here. Auto is the exception:
        // with Auto the router itself switches the session's model each turn,
        // and the picker keeps showing Auto.
        const recordModelKey = sessionRecordChoice && latestLoadedUserChoice === sessionRecordChoice
            ? `${sessionRecordChoice.providerID}/${sessionRecordChoice.modelID}#${sessionRecordChoice.variant ?? ''}`
            : null;
        const recordModelSwitched = recordModelKey !== null
            && useSelectionStore.getState().isSessionModelSwitched(currentSessionId, recordModelKey);
        const markRecordModelFollowed = () => {
            if (recordModelKey) useSelectionStore.getState().markSessionModelFollowed(currentSessionId, recordModelKey);
        };

        // History can never say "Auto": the server replaces the sentinel with
        // a real model before OpenCode stores the message. A saved Auto is the
        // newer truth, so it wins over the model the last turn actually ran on.
        // Until the routing state has loaded, Auto cannot be applied yet, so
        // the restore stays pending instead of letting history overwrite it.
        const savedSessionModel = getSessionModelSelection(currentSessionId);
        const savedAuto = Boolean(savedSessionModel) && isAutoModel(savedSessionModel!.providerId, savedSessionModel!.modelId);
        if (savedAuto && isStaleAutoSelection(savedSessionModel!.providerId, savedSessionModel!.modelId)) {
            // Auto saved under a server that could route; this one cannot.
            useConfigStore.getState().dropStaleAutoSelection();
        } else if (savedAuto) {
            if (!autoReady) return;
            tryApplyModelSelection(AUTO_PROVIDER_ID, AUTO_MODEL_ID, restoreAgentName);
            markRecordModelFollowed();
            latestLoadedUserChoiceRestoreRef.current = restoreKey;
            return;
        } else if (!recordModelSwitched && shouldPreserveManualModelOverride({
            selectionSource: useConfigStore.getState().selectionSource,
            savedSessionModel,
            candidate: latestLoadedUserChoice,
        })) {
            if (savedSessionModel) {
                applyModelSelectionWithVariant(
                    savedSessionModel.providerId,
                    savedSessionModel.modelId,
                    resolveModelVariantSelection(savedSessionModel.providerId, savedSessionModel.modelId),
                    restoreAgentName,
                );
            }
            markRecordModelFollowed();
            latestLoadedUserChoiceRestoreRef.current = restoreKey;
            // The saved-selections effect must still get its one-time run so the
            // persisted session agent is applied via setAgent; only the model
            // was restored here.
            return;
        }

        if (restoreAgentName && useConfigStore.getState().currentAgentName !== restoreAgentName) {
            setAgent(restoreAgentName);
        }

        const historicalVariant = latestLoadedUserChoice.variant
            && getModelVariantOptions(latestLoadedUserChoice.providerID, latestLoadedUserChoice.modelID).includes(latestLoadedUserChoice.variant)
            ? latestLoadedUserChoice.variant
            : undefined;
        // A saved choice may be newer than the last sent message, including an
        // explicit Default. Reloading history must not replace that choice.
        const savedVariant = currentSessionId && restoreAgentName
            ? getAgentModelVariantForSession(
                currentSessionId,
                restoreAgentName,
                latestLoadedUserChoice.providerID,
                latestLoadedUserChoice.modelID,
            )
            : undefined;
        // A newer switch brings its own effort; a record without one says
        // nothing about effort, so the saved choice stays.
        let restoredVariant: string | null | undefined = savedVariant !== undefined ? savedVariant : historicalVariant;
        if (recordModelSwitched && historicalVariant) restoredVariant = historicalVariant;
        const applyResult = applyModelSelectionWithVariant(
            latestLoadedUserChoice.providerID,
            latestLoadedUserChoice.modelID,
            restoredVariant,
            restoreAgentName,
        );
        if (applyResult !== 'applied') {
            return;
        }

        // The effort is not written again here: `applyModelSelectionWithVariant`
        // above already recorded `historicalVariant` for this same agent and
        // model, and a second write can only disagree with the first.
        if (latestLoadedUserChoice.agent) {
            saveSessionAgentSelection(currentSessionId, latestLoadedUserChoice.agent);
        }
        saveSessionModelSelection(currentSessionId, latestLoadedUserChoice.providerID, latestLoadedUserChoice.modelID);
        markRecordModelFollowed();
        latestLoadedUserChoiceRestoreRef.current = restoreKey;
        restoredSessionSelectionRef.current = currentSessionId;

    }, [
        currentSessionId,
        currentAgentName,
        contextHydrated,
        providers,
        hasRenderableCurrentSessionSnapshot,
        latestLoadedUserChoice,
        sessionRecordAgent,
        sessionRecordChoice,
        autoReady,
        resolveLiveAgentName,
        setAgent,
        applyModelSelectionWithVariant,
        tryApplyModelSelection,
        getAgentModelVariantForSession,
        getModelVariantOptions,
        getSessionModelSelection,
        resolveModelVariantSelection,
        saveSessionAgentSelection,
        saveSessionModelSelection,
    ]);

    React.useEffect(() => {
        if (!currentSessionId) {
            latestLoadedUserChoiceRestoreRef.current = null;
            restoredSessionSelectionRef.current = null;
            return;
        }

        // Persisted selections hydrate a session once. Live agent changes are
        // resolved by setAgent and must not be overwritten by session history.
        if (restoredSessionSelectionRef.current === currentSessionId) {
            return;
        }

        if (!contextHydrated || providers.length === 0 || agents.length === 0) {
            return;
        }

        const applySavedSelections = (): 'resolved' | 'waiting' | 'continue' => {
            const savedSessionModel = getSessionModelSelection(currentSessionId);
            const savedAgentName = currentSessionId
                ? useSelectionStore.getState().getSessionAgentSelection(currentSessionId)
                : null;
            if (savedAgentName) {
                const savedModel = getAgentModelForSession(currentSessionId, savedAgentName);
                if (savedModel) {
                    const result = tryApplyModelSelection(savedModel.providerId, savedModel.modelId, savedAgentName);
                    if (result === 'applied') {
                        if (currentAgentName !== savedAgentName) {
                            setAgent(savedAgentName);
                        }
                        return 'resolved';
                    }
                    if (result === 'provider-missing') {
                        return 'waiting';
                    }
                } else {
                    const savedAgent = agents.find((agent) => agent.name === savedAgentName);
                    if (currentAgentName !== savedAgentName) {
                        setAgent(savedAgentName);
                    }
                    if (savedAgent?.model?.providerID && savedAgent.model.id) {
                        return 'resolved';
                    }
                }
            }

            if (savedSessionModel && !isStaleAutoSelection(savedSessionModel.providerId, savedSessionModel.modelId)) {
                const result = tryApplyModelSelection(savedSessionModel.providerId, savedSessionModel.modelId, savedAgentName ?? undefined);
                if (result === 'applied') {
                    if (savedAgentName && currentAgentName !== savedAgentName) {
                        setAgent(savedAgentName);
                    }
                    return 'resolved';
                }
                return 'waiting';
            }

            for (const agent of agents) {
                const selection = getAgentModelForSession(currentSessionId, agent.name);
                if (!selection) {
                    continue;
                }

                const result = tryApplyModelSelection(selection.providerId, selection.modelId, agent.name);
                if (result === 'applied') {
                    if (currentAgentName !== agent.name) {
                        setAgent(agent.name);
                    }
                    const existingSelection = useSelectionStore.getState().getSessionAgentSelection(currentSessionId) || stickySessionAgentRef.current;
                    if (!existingSelection) {
                        saveSessionAgentSelection(currentSessionId, agent.name);
                    }
                    return 'resolved';
                }
                return 'waiting';
            }

            return 'continue';
        };

        const applyFallbackAgent = () => {
            if (agents.length === 0) {
                return;
            }

            const existingSelection = currentSessionId
                ? (useSelectionStore.getState().getSessionAgentSelection(currentSessionId) || stickySessionAgentRef.current)
                : null;

            // If we already have a valid agent selected (often from server-injected mode switch),
            // don't override it with a fallback.
            const preferred =
                (currentSessionId
                    ? (useSelectionStore.getState().getSessionAgentSelection(currentSessionId) || stickySessionAgentRef.current)
                    : null) ||
                currentAgentName;
            if (preferred && agents.some((agent) => agent.name === preferred)) {
                if (currentAgentName !== preferred) {
                    setAgent(preferred);
                }
                return;
            }

            const fallbackAgent = agents.find(agent => agent.name === 'build') || primaryAgents[0] || agents[0];
            if (!fallbackAgent) {
                return;
            }

            if (!existingSelection) {
                saveSessionAgentSelection(currentSessionId, fallbackAgent.name);
            }

            if (currentAgentName !== fallbackAgent.name) {
                setAgent(fallbackAgent.name);
            }

            if (fallbackAgent.model?.providerID && fallbackAgent.model?.id) {
                tryApplyModelSelection(fallbackAgent.model.providerID, fallbackAgent.model.id, fallbackAgent.name);
            }
        };

        const savedOutcome = applySavedSelections();
        if (savedOutcome === 'resolved') {
            restoredSessionSelectionRef.current = currentSessionId;
            return;
        }
        if (savedOutcome === 'waiting') {
            return;
        }

        if (!hasRenderableCurrentSessionSnapshot) {
            // The session's own directory: falling back to the sync directory
            // loads a worktree session into the wrong store and races the
            // chat's own load under a different dedupe key.
            const sessionDirectory = currentSessionDirectory ?? undefined;
            if (!sync.isLoading(currentSessionId, sessionDirectory)) {
                void sync.ensureSessionRenderable(currentSessionId, false, sessionDirectory);
            }
            return;
        }

        if (latestLoadedUserChoice) {
            return;
        }

        applyFallbackAgent();
        restoredSessionSelectionRef.current = currentSessionId;
    }, [
        currentSessionId,
        currentSessionDirectory,
        hasRenderableCurrentSessionSnapshot,
        latestLoadedUserChoice,
        agents,
        primaryAgents,
        currentAgentName,
        getSessionModelSelection,
        getAgentModelForSession,
        setAgent,
        tryApplyModelSelection,
        saveSessionAgentSelection,
        contextHydrated,
        providers,
        sync,
    ]);

    // The picker shows the session's agent, while a send carries the app-wide
    // one. That one drifts on its own: another session or folder sets it, an
    // agent list reload resolves it again. Whatever moved it, it goes back to
    // the session's agent, so the agent shown is the agent sent; the switch
    // brings back the model this session last used with it, and keeps Auto.
    // Both are read live: the restores above may have moved either one in
    // this same commit.
    React.useEffect(() => {
        if (selection || !currentSessionId || !contextHydrated || !agentsResolved) return;
        const sessionAgentName = useSelectionStore.getState().getSessionAgentSelection(currentSessionId);
        if (!sessionAgentName || sessionAgentName === useConfigStore.getState().currentAgentName) return;
        if (!agents.some((agent) => agent.name === sessionAgentName)) return;
        setAgent(sessionAgentName, { keepModel: isAutoSelected });
    }, [agents, agentsResolved, contextHydrated, currentAgentName, currentSessionId, isAutoSelected, selection, sessionSavedAgentName, setAgent]);

    React.useEffect(() => {
        if (selection || !contextHydrated) {
            return;
        }
        const abortController = new AbortController();

        const handleAgentSwitch = async () => {
            try {
                if (currentAgentName !== prevAgentNameRef.current) {
                    prevAgentNameRef.current = currentAgentName;

                    if (currentAgentName && currentSessionId) {
                        await new Promise<void>((resolve) => {
                            const timer = setTimeout(resolve, 50);
                            abortController.signal.addEventListener('abort', () => {
                                clearTimeout(timer);
                                resolve();
                            });
                        });

                        if (abortController.signal.aborted) {
                            return;
                        }

                        const persistedChoice = getAgentModelForSession(currentSessionId, currentAgentName);

                        if (persistedChoice) {
                            const result = tryApplyModelSelection(
                                persistedChoice.providerId,
                                persistedChoice.modelId,
                                currentAgentName,
                            );
                            if (result === 'applied' || result === 'provider-missing') {
                                return;
                            }
                        }
                    }
                }
            } catch (error) {
                console.error('[ModelControls] Agent change error:', error);
            }
        };

        handleAgentSwitch();

        return () => {
            abortController.abort();
        };
    }, [
        currentAgentName,
        currentSessionId,
        getAgentModelForSession,
        tryApplyModelSelection,
        contextHydrated,
        selection,
    ]);

    // Declared before the re-sync below so that, on the render a model switch
    // lands, a pick made on the previous model no longer holds back the new
    // model's default.
    React.useEffect(() => {
        manualVariantSelectionRef.current = false;
    }, [currentProviderId, currentModelId]);

    React.useEffect(() => {
        if (selection) return;
        // Missing discovery/context data cannot invalidate a configured effort.
        // Clearing it here also marks the automatic draft selection as manual.
        if (!contextHydrated || !currentAgentName || (currentModelId && !currentModelForMetadata)) return;

        if (!currentProviderId || !currentModelId) {
            // Switching the draft to another directory empties the automatic
            // model until that directory's catalog resolves it; that gap is not
            // a model without efforts and must not erase the one picked.
            if (!providersResolved) return;
            manualVariantSelectionRef.current = false;
            setCurrentVariant(undefined);
            return;
        }

        if (availableVariants.length === 0) {
            manualVariantSelectionRef.current = false;
            setCurrentVariant(undefined);
            return;
        }

        // The chosen effort does not exist on this model: drop the choice and
        // inherit, rather than pin an explicit "Default" the user never picked.
        if (currentVariant && !availableVariants.includes(currentVariant)) {
            setCurrentVariant(resolveInheritedVariantForModel(currentProviderId, currentModelId));
            return;
        }

        // Draft state (no session yet): seed from the model's configured default, but don't override
        // user selection while drafting.
        if (!currentSessionId) {
            if (currentVariantSelection.override === undefined && !manualVariantSelectionRef.current) {
                const desired = resolveInheritedVariantForModel(currentProviderId, currentModelId);
                setCurrentVariantOverride(undefined, desired);
            }
            return;
        }

        const savedVariant = getAgentModelVariantForSession(
            currentSessionId,
            currentAgentName,
            currentProviderId,
            currentModelId,
        );

        const inheritedVariant = resolveInheritedVariantForModel(currentProviderId, currentModelId);
        if (savedVariant && availableVariants.includes(savedVariant)) {
            setCurrentVariantOverride(savedVariant, inheritedVariant);
        } else if (savedVariant === null || currentVariantSelection.override === null) {
            // "Default" was picked for this session, or is picked right now.
            setCurrentVariantOverride(null, inheritedVariant);
        } else {
            setCurrentVariant(inheritedVariant);
        }
        manualVariantSelectionRef.current = false;
    }, [
        availableVariants,
        currentModelForMetadata,
        contextHydrated,
        currentSessionId,
        currentAgentName,
        currentProviderId,
        currentModelId,
        currentVariant,
        currentVariantSelection.override,
        effectiveCurrentVariant,
        getAgentModelVariantForSession,
        providersResolved,
        resolveInheritedVariantForModel,
        setCurrentVariant,
        setCurrentVariantOverride,
        // `getDefaultVariantForModel` reads these from the store; listing them
        // re-resolves the inherited effort when the Settings defaults change.
        settingsDefaultModel,
        settingsDefaultVariant,
        selection,
    ]);

    const handleVariantSelect = React.useCallback((variant: string | undefined) => {
        if (currentProviderId && currentModelId) {
            // Picked in the effort menu, so no effort means the user picked
            // "Default" — a choice, recorded as `null`.
            commitVariantSelectionForModel(currentProviderId, currentModelId, variant ?? null);
        }
    }, [commitVariantSelectionForModel, currentModelId, currentProviderId]);

    const handleAgentChange = React.useCallback((agentName: string, options?: { closeModelSelector?: boolean }) => {
        if (selection) {
            if (!agentSelectable || !controlledSessionId) return;
            // The pick belongs to the controlled session only; the app-wide
            // agent stays the main chat's.
            saveSessionAgentSelection(controlledSessionId, agentName);
            addRecentAgent(agentName);
            if (options?.closeModelSelector ?? true) {
                setAgentMenuOpen(false);
            }
            return;
        }
        try {
            setAgent(agentName);
            addRecentAgent(agentName);
            if (options?.closeModelSelector ?? true) {
                setAgentMenuOpen(false);
            }

            if (currentSessionId) {
                saveSessionAgentSelection(currentSessionId, agentName);
            }
            if (isCompact) {
                closeMobilePanel();
            }
        } catch (error) {
            console.error('[ModelControls] Handle agent change error:', error);
        }
    }, [
        addRecentAgent,
        agentSelectable,
        closeMobilePanel,
        controlledSessionId,
        currentSessionId,
        isCompact,
        saveSessionAgentSelection,
        setAgent,
        setAgentMenuOpen,
        selection,
    ]);

    const handleCycleAgentFromModelPicker = React.useCallback((direction: 1 | -1) => {
        // Auto hides the agent control, so the shortcut must not change a
        // choice the user cannot see.
        if (isAutoSelected) return;
        const nextAgentName = getCycledPrimaryAgentName(agents, currentAgentName, direction, useUIStore.getState().favoriteAgents);
        if (!nextAgentName) {
            return;
        }
        handleAgentChange(nextAgentName, { closeModelSelector: false });
    }, [agents, currentAgentName, handleAgentChange, isAutoSelected]);

    const getCycleAgentDirectionFromEvent = React.useCallback((event: KeyboardEvent | React.KeyboardEvent): 1 | -1 | null => {
        if (selection) return null;
        const cycleAgentBackwardShortcut = cycleAgentShortcut && !cycleAgentShortcut.includes('shift')
            ? normalizeCombo(`shift+${cycleAgentShortcut}`)
            : '';

        if (cycleAgentBackwardShortcut && eventMatchesShortcut(event, cycleAgentBackwardShortcut)) {
            return -1;
        }

        if (eventMatchesShortcut(event, cycleAgentShortcut)) {
            return 1;
        }

        return null;
    }, [cycleAgentShortcut, selection]);

    const handleProviderAndModelChange = (
        providerId: string,
        modelId: string,
        options?: { applyVariant?: boolean; variant?: string | undefined; agentName?: string | null },
    ) => {
        try {
            const effectiveAgentName = options?.agentName ?? resolveLiveAgentName() ?? undefined;
            // `applyVariant` is only set when the user adjusted the effort in
            // the model picker, so no effort means an explicit "Default".
            const result = options?.applyVariant
                ? applyModelSelectionWithVariant(providerId, modelId, options.variant ?? null, effectiveAgentName)
                : tryApplyModelSelection(providerId, modelId, effectiveAgentName);
            if (result !== 'applied') {
                if (result === 'provider-missing') {
                    console.error('[ModelControls] Provider not available for selection:', providerId);
                } else if (result === 'model-missing') {
                    console.error('[ModelControls] Model not available for selection:', { providerId, modelId });
                }
                return;
            }
            if (!selection && !options?.applyVariant && !isAutoModel(providerId, modelId)) {
                // Add to recent models on successful selection. Auto is pinned, not recent.
                addRecentModel(providerId, modelId);
            }
            if (!selection) {
                // A new session starts on this pick when nothing configured names a
                // model. Only a person's pick writes it, never a session restore.
                setLastSelectedModel(providerId, modelId);
            }
            setAgentMenuOpen(false);
            if (isCompact) {
                closeMobilePanel();
            }
            // Restore focus to chat input after model selection.
            requestAnimationFrame(focusColumnInput);
        } catch (error) {
            console.error('[ModelControls] Handle model change error:', error);
        }
    };

    const getModelDisplayName = (model: ProviderModel | undefined, fallbackModelId?: string) => {
        return getSharedModelDisplayName(model, fallbackModelId, { maxLength: 40 });
    };

    const getProviderDisplayName = () => {
        const provider = providers.find(p => p.id === currentProviderId);
        return provider?.name || currentProviderId;
    };

    const getCurrentModelDisplayName = () => {
        if (!currentModelId) return t('chat.modelControls.selectModel');
        if (isAutoSelected) return t('chat.modelControls.autoModel');
        return getModelDisplayName(displayCurrentModel, currentModelId) || t('chat.modelControls.selectModel');
    };

    const currentModelDisplayName = getCurrentModelDisplayName();
    const modelLabelRef = React.useRef<HTMLSpanElement>(null);
    const isModelLabelTruncated = useIsTextTruncated(modelLabelRef, [currentModelDisplayName, isCompact]);


    const toggleMobileProviderExpansion = React.useCallback((providerId: string) => {
        setExpandedMobileProviders((prev) => {
            const next = new Set(prev);
            if (next.has(providerId)) {
                next.delete(providerId);
            } else {
                next.add(providerId);
            }
            return next;
        });
    }, []);

    const handleLongPressStart = React.useCallback((type: 'model') => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
        }
        longPressTimerRef.current = setTimeout(() => {
            setMobileTooltipOpen(type);
        }, 500);
    }, []);

    const handleLongPressEnd = React.useCallback(() => {
        if (longPressTimerRef.current) {
            clearTimeout(longPressTimerRef.current);
        }
    }, []);

    React.useEffect(() => {
        return () => {
            if (longPressTimerRef.current) {
                clearTimeout(longPressTimerRef.current);
            }
        };
    }, []);

    const renderMobileModelTooltip = () => {
        if (!isCompact || mobileTooltipOpen !== 'model') return null;

        return (
            <MobileOverlayPanel
                open={true}
                onClose={closeMobileTooltip}
                title={currentMetadata?.name || getCurrentModelDisplayName()}
            >
                <div className="flex flex-col gap-1.5">
                    {}
                    <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                            <div className="typography-micro text-muted-foreground mb-0.5">{t('chat.modelControls.provider')}</div>
                        <div className="typography-meta text-foreground font-medium">{getProviderDisplayName()}</div>
                    </div>

                    {}
                    {currentCapabilityIcons.length > 0 && (
                        <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                            <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.capabilities')}</div>
                            <div className="flex flex-wrap gap-1.5">
                                {currentCapabilityIcons.map(({ key, icon, label }) => (
                                    <div key={key} className="flex items-center gap-1.5">
                                        <IconBadge key={`cap-${key}`} iconName={icon} label={label} />
                                        <span className="typography-meta text-foreground">{label}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {}
                    {(inputModalityIcons.length > 0 || outputModalityIcons.length > 0) && (
                        <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                            <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.modalities')}</div>
                            <div className="flex flex-col gap-1">
                                {inputModalityIcons.length > 0 && (
                                    <div className="flex items-center gap-2">
                                        <span className="typography-meta text-muted-foreground w-12">{t('chat.modelControls.input')}</span>
                                        <div className="flex gap-1">
                                            {inputModalityIcons.map(({ key, icon, label }) => <IconBadge key={`input-${key}`} iconName={icon} label={`${label} input`} />)}
                                        </div>
                                    </div>
                                )}
                                {outputModalityIcons.length > 0 && (
                                    <div className="flex items-center gap-2">
                                        <span className="typography-meta text-muted-foreground w-12">{t('chat.modelControls.output')}</span>
                                        <div className="flex gap-1">
                                            {outputModalityIcons.map(({ key, icon, label }) => <IconBadge key={`output-${key}`} iconName={icon} label={`${label} output`} />)}
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {}
                    <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                        <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.limits')}</div>
                        <div className="flex flex-col gap-0.5">
                            <div className="flex items-center justify-between">
                                <span className="typography-meta text-muted-foreground">{t('chat.modelControls.context')}</span>
                                <span className="typography-meta font-medium text-foreground">{formatTokens(currentMetadata?.limit?.context)}</span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="typography-meta text-muted-foreground">{t('chat.modelControls.output')}</span>
                                <span className="typography-meta font-medium text-foreground">{formatTokens(currentMetadata?.limit?.output)}</span>
                            </div>
                        </div>
                    </div>

                    {}
                    <div className="rounded-xl border border-border/40 bg-sidebar/30 px-2 py-1.5">
                        <div className="typography-micro text-muted-foreground mb-1">{t('chat.modelControls.metadata')}</div>
                        <div className="flex flex-col gap-0.5">
                            <div className="flex items-center justify-between">
                                <span className="typography-meta text-muted-foreground">{t('chat.modelControls.knowledge')}</span>
                                <span className="typography-meta font-medium text-foreground">{formatKnowledge(currentMetadata?.knowledge)}</span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="typography-meta text-muted-foreground">{t('chat.modelControls.release')}</span>
                                <span className="typography-meta font-medium text-foreground">{formatDate(currentMetadata?.release_date)}</span>
                            </div>
                        </div>
                    </div>
                </div>
            </MobileOverlayPanel>
        );
    };

    const renderMobileModelPanel = () => {
        if (!isCompact) return null;

        const normalizedQuery = mobileModelQuery.trim();
        const filteredFavorites = favoriteModelsList.filter(({ model, providerID }) => {
            const provider = providers.find((entry) => entry.id === providerID);
            const providerName = provider?.name || providerID;
            const modelName = getModelDisplayName(model);
            return normalizedQuery.length === 0
                || matchesModelSearch(modelName, normalizedQuery)
                || matchesModelSearch(providerName, normalizedQuery);
        });

        const filteredRecents = recentModelsList.filter(({ model, providerID }) => {
            const provider = providers.find((entry) => entry.id === providerID);
            const providerName = provider?.name || providerID;
            const modelName = getModelDisplayName(model);
            return normalizedQuery.length === 0
                || matchesModelSearch(modelName, normalizedQuery)
                || matchesModelSearch(providerName, normalizedQuery);
        });

        const filteredProviders: {
            provider: (typeof visibleProviders)[number];
            providerModels: ProviderModel[];
            matchesProvider: boolean;
        }[] = [];
        for (const provider of visibleProviders) {
            const providerModels = Array.isArray(provider.models) ? provider.models : [];
            const matchesProvider = normalizedQuery.length === 0
                ? true
                : matchesModelSearch(provider.name, normalizedQuery) || matchesModelSearch(provider.id, normalizedQuery);
            const matchingModels = normalizedQuery.length === 0
                ? providerModels
                : providerModels.filter((model: ProviderModel) => {
                    const name = getModelDisplayName(model);
                    const id = typeof model.id === 'string' ? model.id : '';
                    return matchesModelSearch(name, normalizedQuery) || matchesModelSearch(id, normalizedQuery);
                });
            const resolvedModels = matchesProvider && normalizedQuery.length > 0 ? providerModels : matchingModels;
            if (matchesProvider || resolvedModels.length > 0) {
                filteredProviders.push({ provider, providerModels: resolvedModels, matchesProvider });
            }
        }

        const handleMobileModelApply = (providerId: string, modelId: string, variant: string | null | undefined) => {
            // Chosen in the mobile model sheet, and the row already showed this
            // effort: no effort there means the user is applying "Default".
            const result = applyModelSelectionWithVariant(providerId, modelId, variant ?? null);
            if (result !== 'applied') {
                if (result === 'provider-missing') {
                    console.error('[ModelControls] Provider not available for selection:', providerId);
                } else if (result === 'model-missing') {
                    console.error('[ModelControls] Model not available for selection:', { providerId, modelId });
                }
                return;
            }
            if (!selection) setLastSelectedModel(providerId, modelId);

            setExpandedMobileModelKey(null);
            closeMobilePanel();
            requestAnimationFrame(focusColumnInput);
        };

        const openMobileVariantOverflow = (providerId: string, modelId: string) => {
            setMobileVariantTarget({ providerId, modelId });
            setActiveMobilePanel('variant');
        };

        const renderMobileModelRow = ({
            model,
            providerId,
            modelId,
            showProviderLogo,
        }: {
            model: ProviderModel;
            providerId: string;
            modelId: string;
            showProviderLogo: boolean;
        }) => {
            const rowKey = buildModelRefKey(providerId, modelId);
            const isSelected = providerId === currentProviderId && modelId === currentModelId;
            const metadata = mergeModelMetadataWithLiveModel(providerId, model, getModelMetadata(providerId, modelId));
            const variantOptions = getModelVariantOptions(providerId, modelId);
            const hasVariants = variantOptions.length > 0;
            const resolvedVariant = resolveModelVariantSelection(providerId, modelId);
            // An engine's default level stands in for "Default", which the row then does not offer.
            const rowDefaultEffort = engineDefaultEffortFor(engineCatalog, providerId, variantOptions);
            const shownVariant = resolvedVariant ?? rowDefaultEffort ?? undefined;
            // Both an explicit "Default" and no choice at all read as "Default".
            const variantLabel = hasVariants ? effortLabel(shownVariant) : null;
            const isExpanded = expandedMobileModelKey === rowKey;
            const rowVariantOptions: Array<string | undefined> = rowDefaultEffort ? variantOptions : [undefined, ...variantOptions];
            const inlineVariantOptions = rowVariantOptions.slice(0, MAX_INLINE_MOBILE_VARIANT_OPTIONS);
            const hasVariantOverflow = inlineVariantOptions.length < rowVariantOptions.length;
            const capabilityIcons = getCapabilityIcons(metadata).map((icon) => ({
                ...icon,
                label: localizeMetaLabel(icon.label),
            }));
            const modalityIcons = [
                ...getModalityIcons(metadata, 'input').map((icon) => ({ ...icon, label: localizeMetaLabel(icon.label) })),
                ...getModalityIcons(metadata, 'output').map((icon) => ({ ...icon, label: localizeMetaLabel(icon.label) })),
            ];
            const indicatorIcons = Array.from(
                new Map([...capabilityIcons, ...modalityIcons].map((icon) => [icon.key, icon])).values()
            );
            const contextText = metadata?.limit?.context ? `${formatTokens(metadata.limit.context)} ctx` : null;
            // Listed, greyed out, and not chosen by a tap; the provider card names the reason.
            const unavailable = unavailableProviders.get(providerId);

            return (
                <div
                    key={`mobile-model-${providerId}-${modelId}`}
                    className={cn(
                        'border-b border-border/30 last:border-b-0',
                        isSelected && 'bg-interactive-selection/15 text-interactive-selection-foreground'
                    )}
                >
                    <div className={cn('flex items-center gap-2 px-2 py-1.5', unavailable && 'opacity-50')}>
                        <button
                            type="button"
                            disabled={Boolean(unavailable)}
                            title={unavailable?.hint}
                            onClick={() => handleMobileModelApply(providerId, modelId, resolvedVariant)}
                            className={cn(
                                'flex flex-1 min-w-0 items-start gap-2 text-start disabled:cursor-not-allowed',
                                'focus:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded-lg'
                            )}
                        >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <div className="flex min-w-0 items-center gap-1.5">
                                    {isAutoModel(providerId, modelId) ? (
                                        <Icon name="openchamber" className="size-3.5 flex-shrink-0" />
                                    ) : showProviderLogo ? (
                                        <ProviderLogo providerId={providerId} className="size-3.5 flex-shrink-0" />
                                    ) : null}
                                    <span className="typography-meta font-medium text-foreground truncate">
                                        {getModelDisplayName(model)}
                                    </span>
                                    {isSelected ? <Icon name="check" className="size-4 flex-shrink-0 text-inherit" /> : null}
                                    {/* Favorites and recents sit outside the provider card that names the reason. */}
                                    {unavailable && showProviderLogo ? (
                                        <span className="typography-micro flex-shrink-0 text-muted-foreground">{unavailable.hint}</span>
                                    ) : null}
                                    {renderHandoffBadge(providerId)}
                                </div>
                                {contextText || indicatorIcons.length > 0 ? (
                                    <div className="flex min-w-0 items-center gap-1.5 overflow-hidden typography-micro text-muted-foreground">
                                        {contextText ? (
                                            <span className="whitespace-nowrap flex-shrink-0">
                                                {contextText}
                                            </span>
                                        ) : null}
                                        {contextText && indicatorIcons.length > 0 ? (
                                            <span aria-hidden="true" className="h-3 w-px flex-shrink-0 bg-border/50" />
                                        ) : null}
                                        {indicatorIcons.length > 0 ? (
                                            <div className="flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap ps-0.5">
                                                {indicatorIcons.map(({ key, icon: iconName, label }) => (
                                                <span
                                                    key={`meta-${providerId}-${modelId}-${key}`}
                                                    className="flex size-4 flex-shrink-0 items-center justify-center text-muted-foreground"
                                                    title={label}
                                                    aria-label={label}
                                                >
                                                    <Icon name={iconName} className="size-3" />
                                                </span>
                                            ))}
                                            </div>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        </button>
                        {hasVariants ? (
                            <button
                                type="button"
                                disabled={Boolean(unavailable)}
                                onClick={() => setExpandedMobileModelKey((prev) => prev === rowKey ? null : rowKey)}
                                className="flex items-center gap-0.5 typography-micro font-medium text-muted-foreground hover:text-foreground disabled:pointer-events-none flex-shrink-0"
                                aria-expanded={isExpanded}
                                aria-label={isExpanded ? t('chat.composer.effort.hideLevels') : t('chat.composer.effort.showLevels')}
                            >
                                <span className="whitespace-nowrap">{variantLabel}</span>
                                {isExpanded ? <Icon name="arrow-down-s" className="size-3.5" /> : <Icon name="arrow-right-s" className="size-3.5" />}
                            </button>
                        ) : null}
                        <div className="flex flex-shrink-0 items-center gap-1.5">
                            <button
                                type="button"
                                onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    toggleFavoriteModel(providerId, modelId);
                                }}
                                className={cn(
                                    'model-favorite-button flex size-5 items-center justify-center hover:text-primary/80 flex-shrink-0',
                                    isFavoriteModel(providerId, modelId) ? 'text-primary' : 'text-muted-foreground'
                                )}
                                aria-label={isFavoriteModel(providerId, modelId)
                                    ? t('chat.modelControls.unfavoriteAria')
                                    : t('chat.modelControls.favoriteAria')}
                                title={isFavoriteModel(providerId, modelId)
                                    ? t('chat.modelControls.removeFromFavorites')
                                    : t('chat.modelControls.addToFavorites')}
                            >
                                {isFavoriteModel(providerId, modelId) ? (
                                    <Icon name="star-fill" className="size-4" />
                                ) : (
                                    <Icon name="star" className="size-4" />
                                )}
                            </button>
                        </div>
                    </div>
                    {isExpanded && hasVariants && !unavailable ? (
                        <div className="border-t border-border/30 p-2">
                            <div className="flex flex-wrap gap-2">
                                {inlineVariantOptions.map((variantOption) => {
                                    const isVariantSelected = variantOption === shownVariant || (!variantOption && !shownVariant);
                                    return (
                                        <button
                                            key={`${rowKey}-variant-${variantOption ?? 'default'}`}
                                            type="button"
                                            onClick={() => handleMobileModelApply(providerId, modelId, variantOption)}
                                            className={cn(
                                                'inline-flex items-center rounded-full border px-2.5 py-1 typography-meta font-medium',
                                                isVariantSelected
                                                    ? 'border-border bg-interactive-selection text-interactive-selection-foreground'
                                                    : 'border-border/40 text-muted-foreground hover:bg-interactive-hover/50'
                                            )}
                                            aria-pressed={isVariantSelected}
                                        >
                                            {effortLabel(variantOption)}
                                        </button>
                                    );
                                })}
                                {hasVariantOverflow ? (
                                    <button
                                        type="button"
                                        onClick={() => openMobileVariantOverflow(providerId, modelId)}
                                        className="inline-flex items-center rounded-full border border-border/40 px-2.5 py-1 typography-meta font-medium text-muted-foreground hover:bg-interactive-hover/50"
                                        aria-label={t('chat.composer.effort.moreLevels')}
                                    >
                                        {t('inlineComment.actions.showMore')}
                                    </button>
                                ) : null}
                            </div>
                        </div>
                    ) : null}
                </div>
            );
        };

        const mobileAutoEntry = autoEntry && (normalizedQuery.length === 0 || getModelDisplayName(autoEntry.model).toLowerCase().includes(normalizedQuery.toLowerCase()))
            ? autoEntry
            : null;
        const hasResults = Boolean(mobileAutoEntry) || filteredFavorites.length > 0 || filteredRecents.length > 0 || filteredProviders.length > 0;

        return (
            <MobileOverlayPanel
                open={activeMobilePanel === 'model'}
                onClose={closeMobilePanel}
                title={t('chat.modelControls.selectModel')}
            >
                <div className="flex flex-col gap-2">
                    <div>
                        <div className="relative">
                            <Icon name="search" className="absolute inset-s-2 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                            <Input
                                value={mobileModelQuery}
                                onChange={(event) => {
                                    setMobileModelQuery(event.target.value);
                                    setExpandedMobileModelKey(null);
                                }}
                                        placeholder={t('chat.modelControls.searchProvidersOrModels')}
                                className="ps-7 h-9 rounded-xl border-border/40 bg-[var(--surface-elevated)] typography-meta"
                            />
                            {mobileModelQuery && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setMobileModelQuery('');
                                        setExpandedMobileModelKey(null);
                                    }}
                                    className="absolute inset-e-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                                    aria-label={t('chat.modelControls.clearSearch')}
                                >
                                    <Icon name="close-circle" className="size-4" />
                                </button>
                            )}
                        </div>
                    </div>

                    {!hasResults && (
                        <div className="px-3 py-8 text-center typography-meta text-muted-foreground">
                            {t('chat.modelControls.noProvidersOrModelsFound')}
                        </div>
                    )}

                    {mobileAutoEntry ? (
                        <div className="rounded-xl border border-border/40 bg-[var(--surface-elevated)] overflow-hidden">
                            <div className="flex flex-col">
                                {renderMobileModelRow({
                                    model: mobileAutoEntry.model,
                                    providerId: mobileAutoEntry.providerID,
                                    modelId: mobileAutoEntry.modelID,
                                    showProviderLogo: false,
                                })}
                            </div>
                        </div>
                    ) : null}

                    {/* Favorites Section for Mobile */}
                    {filteredFavorites.length > 0 && (
                        <div className="rounded-xl border border-border/40 bg-[var(--surface-elevated)] overflow-hidden">
                            <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                <Icon name="star-fill" className="size-3 inline-block me-1.5 text-primary" />
                                {t('chat.modelControls.favorites')}
                            </div>
                            <div className="flex flex-col border-t border-border/30">
                                {filteredFavorites.map(({ model, providerID, modelID }) => renderMobileModelRow({
                                    model,
                                    providerId: providerID,
                                    modelId: modelID,
                                    showProviderLogo: true,
                                }))}
                            </div>
                        </div>
                    )}

                    {/* Recent Section for Mobile */}
                    {filteredRecents.length > 0 && (
                        <div className="rounded-xl border border-border/40 bg-[var(--surface-elevated)] overflow-hidden">
                            <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                                <Icon name="time" className="size-3 inline-block me-1.5" />
                                {t('chat.modelControls.recent')}
                            </div>
                            <div className="flex flex-col border-t border-border/30">
                                {filteredRecents.map(({ model, providerID, modelID }) => renderMobileModelRow({
                                    model,
                                    providerId: providerID,
                                    modelId: modelID,
                                    showProviderLogo: true,
                                }))}
                            </div>
                        </div>
                    )}

                    {filteredProviders.map(({ provider, providerModels }) => {
                        if (providerModels.length === 0) {
                            return null;
                        }

                        const isActiveProvider = provider.id === currentProviderId;
                        const isExpanded = expandedMobileProviders.has(provider.id) || normalizedQuery.length > 0;
                        const unavailable = unavailableProviders.get(provider.id);

                         return (
                             <div key={provider.id} className="rounded-xl border border-border/40 bg-[var(--surface-elevated)] overflow-hidden">
                                <button
                                    type="button"
                                    onClick={() => {
                                        if (normalizedQuery.length > 0) {
                                            return;
                                        }
                                        toggleMobileProviderExpansion(provider.id);
                                    }}
                                    className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-start"
                                    aria-expanded={isExpanded}
                                >
                                    <div className="flex items-center gap-2">
                                        <ProviderLogo
                                            providerId={provider.id}
                                            className="size-3.5"
                                        />
                                        <span className="typography-meta font-medium text-foreground">
                                            {provider.name}
                                        </span>
                                        {isActiveProvider && (
                                            <span className="typography-micro text-primary/80">{t('chat.modelControls.current')}</span>
                                        )}
                                        {unavailable ? (
                                            <span className="typography-micro text-muted-foreground">· {unavailable.hint}</span>
                                        ) : null}
                                    </div>
                                    {isExpanded ? (
                                        <Icon name="arrow-down-s" className="size-3 text-muted-foreground" />
                                    ) : (
                                        <Icon name="arrow-right-s" className="size-3 text-muted-foreground" />
                                    )}
                                </button>

                                {isExpanded && unavailable?.fixCommand ? (
                                    <EngineFixCommand command={unavailable.fixCommand} className="mx-2 mb-1.5" />
                                ) : null}
                                {isExpanded && providerModels.length > 0 && (
                                    <div className="flex flex-col border-t border-border/30">
                                        {providerModels.map((model: ProviderModel) => renderMobileModelRow({
                                            model,
                                            providerId: provider.id as string,
                                            modelId: model.id as string,
                                            showProviderLogo: false,
                                        }))}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            </MobileOverlayPanel>
        );
    };

    const renderMobileVariantPanel = () => {
        if (!isCompact) return null;

        const targetProviderId = mobileVariantTarget?.providerId ?? currentProviderId;
        const targetModelId = mobileVariantTarget?.modelId ?? currentModelId;
        if (!targetProviderId || !targetModelId) return null;

        const targetVariants = getModelVariantOptions(targetProviderId, targetModelId);
        if (targetVariants.length === 0) return null;

        // An engine's default level stands in for "Default", which the sheet then does not offer.
        const targetDefaultEffort = engineDefaultEffortFor(engineCatalog, targetProviderId, targetVariants);
        const selectedVariant = resolveModelVariantSelection(targetProviderId, targetModelId) ?? targetDefaultEffort ?? undefined;
        const isDefault = !selectedVariant;

        const handleBack = () => {
            setActiveMobilePanel('model');
        };

        const handleSelect = (variant: string | undefined) => {
            // Chosen in the mobile effort panel: no effort means "Default".
            const result = applyModelSelectionWithVariant(targetProviderId, targetModelId, variant ?? null);
            if (result !== 'applied') {
                return;
            }

            closeMobilePanel();
            requestAnimationFrame(focusColumnInput);
        };

        return (
            <MobileOverlayPanel
                open={activeMobilePanel === 'variant'}
                onClose={closeMobilePanel}
                title={t('chat.composer.effort.title')}
                renderHeader={mobileVariantTarget ? ((closeButton) => (
                    <div className="flex items-center justify-between px-3 py-2 border-b border-border/40">
                        <button
                            type="button"
                            onClick={handleBack}
                            className="flex items-center gap-1 rounded-lg px-1.5 py-1 typography-meta text-muted-foreground hover:bg-interactive-hover"
                        >
                            <Icon name="arrow-go-back" className="size-4" />
                            <span>{t('onboarding.common.actions.back')}</span>
                        </button>
                        <h2 className="typography-ui-label font-semibold text-foreground">{t('chat.composer.effort.title')}</h2>
                        {closeButton}
                    </div>
                )) : undefined}
            >
                <div className="flex flex-col gap-1.5">
                    {targetDefaultEffort ? null : (
                        <button
                            type="button"
                            className={cn(
                                'flex w-full items-center justify-between gap-2 rounded-xl border px-2 py-1.5 text-start',
                                'focus:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                                isDefault ? 'border-border bg-interactive-selection text-interactive-selection-foreground' : 'border-border/40'
                            )}
                            onClick={() => handleSelect(undefined)}
                        >
                            <span className="typography-meta font-medium text-foreground">{t('chat.modelControls.default')}</span>
                            {isDefault && <Icon name="check" className="size-4 text-inherit flex-shrink-0" />}
                        </button>
                    )}

                    {targetVariants.map((variant) => {
                        const selected = selectedVariant === variant;
                        const text = describeEffortLevel(t, variant);

                        return (
                            <button
                                key={variant}
                                type="button"
                                className={cn(
                                    'flex w-full items-center justify-between gap-2 rounded-xl border px-2 py-1.5 text-start',
                                    'focus:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                                    selected ? 'border-border bg-interactive-selection text-interactive-selection-foreground' : 'border-border/40'
                                )}
                                onClick={() => handleSelect(variant)}
                            >
                                <span className="flex min-w-0 flex-col gap-0.5">
                                    <span className="typography-meta font-medium text-inherit">
                                        {text.label}
                                        {variant === targetDefaultEffort ? (
                                            <span className="ms-1.5 typography-micro font-normal text-muted-foreground">{t('chat.composer.effort.modelDefault')}</span>
                                        ) : null}
                                    </span>
                                    {text.description ? <span className="typography-micro text-muted-foreground">{text.description}</span> : null}
                                </span>
                                {selected && <Icon name="check" className="size-4 text-inherit flex-shrink-0" />}
                            </button>
                        );
                    })}
                </div>
            </MobileOverlayPanel>
        );
    };

    const renderModelTooltipContent = () => (
        <TooltipContent align="start" sideOffset={8} className="max-w-[320px]">
            {currentMetadata ? (
                <div className="flex min-w-[240px] flex-col gap-3">
                    <div className="flex flex-col gap-0.5">
                        <span className="typography-micro font-semibold text-foreground">
                            {currentMetadata.name || getCurrentModelDisplayName()}
                        </span>
                        <span className="typography-meta text-muted-foreground">{getProviderDisplayName()}</span>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground">{t('chat.modelControls.capabilities')}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                            {currentCapabilityIcons.length > 0 ? (
                                currentCapabilityIcons.map(({ key, icon, label }) =>
                                    <IconBadge key={`cap-${key}`} iconName={icon} label={label} />
                                )
                            ) : (
                                <span className="typography-meta text-muted-foreground">{t('chat.modelControls.modeValue.none')}</span>
                            )}
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground">{t('chat.modelControls.modalities')}</span>
                        <div className="flex flex-col gap-1">
                            <div className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground">{t('chat.modelControls.input')}</span>
                                <div className="flex items-center gap-1.5">
                                    {inputModalityIcons.length > 0
                                        ? inputModalityIcons.map(({ key, icon, label }) =>
                                              <IconBadge key={`input-${key}`} iconName={icon} label={`${label} input`} />
                                          )
                                        : <span className="typography-meta text-muted-foreground">-</span>}
                                </div>
                            </div>
                            <div className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground">{t('chat.modelControls.output')}</span>
                                <div className="flex items-center gap-1.5">
                                    {outputModalityIcons.length > 0
                                        ? outputModalityIcons.map(({ key, icon, label }) =>
                                              <IconBadge key={`output-${key}`} iconName={icon} label={`${label} output`} />
                                          )
                                        : <span className="typography-meta text-muted-foreground">-</span>}
                                </div>
                            </div>
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground">{t('chat.modelControls.costPerMillion')}</span>
                        {costRows.map((row) => (
                            <div key={row.label} className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground">{row.label}</span>
                                <span className="typography-meta font-medium text-foreground">{row.value}</span>
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground">{t('chat.modelControls.limits')}</span>
                        {limitRows.map((row) => (
                            <div key={row.label} className="flex items-center justify-between gap-3">
                                <span className="typography-meta font-medium text-muted-foreground">{row.label}</span>
                                <span className="typography-meta font-medium text-foreground">{row.value}</span>
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className="typography-meta font-semibold uppercase tracking-wide text-muted-foreground">{t('chat.modelControls.metadata')}</span>
                        <div className="flex items-center justify-between gap-3">
                            <span className="typography-meta font-medium text-muted-foreground">{t('chat.modelControls.knowledge')}</span>
                            <span className="typography-meta font-medium text-foreground">{formatKnowledge(currentMetadata.knowledge)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <span className="typography-meta font-medium text-muted-foreground">{t('chat.modelControls.release')}</span>
                            <span className="typography-meta font-medium text-foreground">{formatDate(currentMetadata.release_date)}</span>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="min-w-[200px] typography-meta text-muted-foreground">{t('chat.modelControls.metadataUnavailable')}</div>
            )}
        </TooltipContent>
    );

    const renderModelSelector = () => {
        if (isCompact && selection) {
            return <MobileModelButton
                model={selection.model}
                onOpenModel={() => setActiveMobilePanel('model')}
                className="model-controls__model-trigger flex-shrink-0"
            />;
        }
        const handleThinkingVariantKey = (e: React.KeyboardEvent, selectedItem: ModelPickerEntry) => {
            keyboardOwnsModelSelectionRef.current = true;
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;

            const { providerID, modelID } = selectedItem;
            const canonicalProvider = useConfigStore.getState().providers.find((provider) => provider.id === providerID);
            const canonicalModel = canonicalProvider?.models.find((model) => model.id === modelID) as { variants?: ModelVariantSource } | undefined;
            const variantKeys = canonicalModel?.variants ? listModelVariantIds(canonicalModel.variants) : getModelVariantOptions(providerID, modelID);
            if (variantKeys.length === 0) return false;

            e.preventDefault();
            e.stopPropagation();

            const mapKey = buildModelRefKey(providerID, modelID);
            const hasPendingVariant = pendingThinkingVariants.has(mapKey);
            const currentPending = pendingThinkingVariants.get(mapKey);
            // An engine's default level stands in for "Default", which the cycle then skips.
            const rowDefaultEffort = engineDefaultEffortFor(engineCatalog, providerID, variantKeys);
            const activeModelVariant = (hasPendingVariant ? currentPending : (currentProviderId === providerID && currentModelId === modelID ? currentVariant : undefined))
                ?? rowDefaultEffort
                ?? undefined;

            const variantsWithDefault: Array<string | undefined> = rowDefaultEffort ? variantKeys : [undefined, ...variantKeys];
            const currentVariantIndex = variantsWithDefault.indexOf(activeModelVariant);
            const safeCurrentIndex = currentVariantIndex >= 0 ? currentVariantIndex : 0;
            // The next level lies toward the end of the line: right in LTR, left in RTL.
            const forwardKey = isRightToLeft(e.currentTarget) ? 'ArrowLeft' : 'ArrowRight';
            const direction = e.key === forwardKey ? 1 : -1;
            const nextVariantIndex = (safeCurrentIndex + direction + variantsWithDefault.length) % variantsWithDefault.length;
            const nextVariant = variantsWithDefault[nextVariantIndex];

            setPendingThinkingVariants((prev) => {
                const next = new Map(prev);
                next.set(mapKey, nextVariant);
                return next;
            });
            setAdjustedThinkingModels((prev) => {
                const next = new Set(prev);
                next.add(mapKey);
                return next;
            });
            setModelPickerRenderVersion((version) => version + 1);
            return true;
        };

        const handleModelPickerKeyDown = (e: React.KeyboardEvent, selectedItem: ModelPickerEntry | undefined) => {
            const cycleAgentDirection = getCycleAgentDirectionFromEvent(e);
            if (cycleAgentDirection) {
                e.preventDefault();
                handleCycleAgentFromModelPicker(cycleAgentDirection);
                return;
            }

            if (selectedItem) handleThinkingVariantKey(e, selectedItem);
        };

        const handleSharedModelSelect = (entry: ModelPickerEntry) => {
            const mapKey = buildModelRefKey(entry.providerID, entry.modelID);
            const pendingVariant = pendingThinkingVariants.get(mapKey);
            const wasAdjusted = adjustedThinkingModels.has(mapKey);
            const effectiveAgentName = resolveLiveAgentName();

            handleProviderAndModelChange(entry.providerID, entry.modelID, wasAdjusted
                ? { applyVariant: true, variant: pendingVariant, agentName: effectiveAgentName }
                : { agentName: effectiveAgentName });
        };

        const handleModelShortcutKeyDownCapture = (e: React.KeyboardEvent) => {
            const cycleAgentDirection = getCycleAgentDirectionFromEvent(e);
            if (!cycleAgentDirection) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();
            keyboardOwnsModelSelectionRef.current = true;
            handleCycleAgentFromModelPicker(cycleAgentDirection);
        };

        const handleModelMenuOpenChange = (nextOpen: boolean) => {
            setAgentMenuOpen(nextOpen);
        };

        const modelPickerLabels = {
            searchPlaceholder: t('chat.modelControls.searchModels'),
            list: t('chat.modelControls.modelListAria'),
            noResults: t('chat.modelControls.noModelsFound'),
            favorites: t('chat.modelControls.favorites'),
            recent: t('chat.modelControls.recent'),
            keyboardHint: t('chat.modelControls.keyboardHintNavigate'),
            favorite: t('chat.modelControls.favoriteAria'),
            unfavorite: t('chat.modelControls.unfavoriteAria'),
            provider: t('chat.modelControls.provider'),
            capabilities: t('chat.modelControls.capabilities'),
            capabilityToolCalling: t('chat.modelControls.capability.toolCalling'),
            capabilityReasoning: t('chat.modelControls.capability.reasoning'),
            input: t('chat.modelControls.input'),
            output: t('chat.modelControls.output'),
            costPerMillion: t('chat.modelControls.costPerMillion'),
        };

        const renderThinkingSlot = (entry: ModelPickerEntry, { isHighlighted, isSelected }: { isHighlighted: boolean; isSelected: boolean }) => {
            const rowVariants = getModelVariantOptions(entry.providerID, entry.modelID);
            const hasThinkingVariants = rowVariants.length > 0;
            const mapKey = buildModelRefKey(entry.providerID, entry.modelID);
            const wasAdjusted = adjustedThinkingModels.has(mapKey);
            if (!hasThinkingVariants || (!isHighlighted && !isSelected)) return null;

            const hasPendingVariant = pendingThinkingVariants.has(mapKey);
            const pendingVariant = pendingThinkingVariants.get(mapKey);
            const effectiveVariant = (hasPendingVariant ? pendingVariant : (isSelected ? currentVariant : undefined))
                ?? engineDefaultEffortFor(engineCatalog, entry.providerID, rowVariants)
                ?? undefined;

            return (
                <span className={cn(
                    'typography-micro whitespace-nowrap',
                    // A narrow menu has room for the model name or for this, not both.
                    !wasAdjusted && '@max-2xs:hidden',
                    isHighlighted
                        ? (wasAdjusted ? 'text-interactive-selection-foreground' : 'text-interactive-selection-foreground/70')
                        : (wasAdjusted ? 'text-foreground' : 'text-muted-foreground'),
                )}>
                    {t('chat.composer.effort.rowValue', { level: effortLabel(effectiveVariant) })}
                </span>
            );
        };

        const renderRowEnd = (entry: ModelPickerEntry, state: { isHighlighted: boolean; isSelected: boolean }) => (
            <>
                {renderHandoffBadge(entry.providerID)}
                {renderThinkingSlot(entry, state)}
            </>
        );

        return (
            <Tooltip delayDuration={600}>
                {!isCompact ? (
                    <DropdownMenu open={isReady && agentMenuOpen} onOpenChange={isReady ? handleModelMenuOpenChange : undefined}>
                        <TooltipTrigger asChild>
                            <DropdownMenuTrigger asChild nativeButton={false}>
                                <div
                                    ref={modelTriggerRef}
                                    className={cn(
                                        'model-controls__model-trigger flex flex-shrink-0 items-center gap-1.5 cursor-pointer select-none hover:bg-transparent hover:opacity-70 min-w-0',
                                        buttonHeight
                                    )}
                                    aria-label={modelSelectionReady ? t('chat.composer.model.triggerAria', { model: currentModelDisplayName }) : readinessLabel}
                                >
                                    {!modelSelectionReady ? (
                                        <>
                                            <ReadinessMark unavailable={isUnavailable} className={cn(controlIconSize, 'text-muted-foreground flex-shrink-0')} />
                                            <span className={cn(
                                                'model-controls__model-label',
                                                controlTextSize,
                                                'font-medium whitespace-nowrap text-muted-foreground min-w-0'
                                            )}>
                                                {readinessLabel}
                                            </span>
                                        </>
                                    ) : isAutoSelected ? (
                                        <Icon name="openchamber" className={cn(controlIconSize, 'flex-shrink-0')} />
                                    ) : currentProviderId ? (
                                        <>
                                            {/* Provider logos read smaller than the sprite icons
                                                beside them at the same box size, so they get a step up. */}
                                            <span className="oc-working-mark flex flex-shrink-0">
                                                <ProviderLogo
                                                    providerId={currentProviderId}
                                                    className={cn(providerLogoSize, 'model-controls__logo animate-status-logo')}
                                                />
                                            </span>
                                            <Icon name="pencil-ai" className={cn(controlIconSize, 'text-primary/60 hidden')} />
                                        </>
                                    ) : (
                                        <Icon name="pencil-ai" className={cn(controlIconSize, 'text-muted-foreground')} />
                                    )}
                                    {modelSelectionReady && (
                                        <span
                                            ref={modelLabelRef}
                                            key={`${currentProviderId}-${currentModelId}`}
                                            className={cn(
                                                'model-controls__model-label overflow-hidden',
                                                controlTextSize,
                                                'font-medium whitespace-nowrap text-foreground min-w-0',
                                                'max-w-[260px]'
                                            )}
                                        >
                                            <span className={cn('marquee-text', isModelLabelTruncated && 'marquee-text--active')}>
                                                {currentModelDisplayName}
                                            </span>
                                        </span>
                                    )}
                                    {modelSelectionReady ? (
                                        <Icon name="arrow-down-s" className="size-3.5 -ms-1 flex-shrink-0 opacity-60" aria-hidden="true" />
                                    ) : null}
                                </div>
                            </DropdownMenuTrigger>
                        </TooltipTrigger>
                        <DropdownMenuContent
                            side={modelMenuSide}
                            className="@container w-[min(380px,calc(100vw-2rem),var(--available-width))] p-0 flex flex-col overflow-hidden"
                            align="start"
                            constrainToMain
                            collisionAvoidance={{ side: 'none', align: 'shift' }}
                            onKeyDownCapture={handleModelShortcutKeyDownCapture}
                        >
                            {!selection && <div className="p-1 border-b border-border/40">
                                <button
                                    type="button"
                                    onClick={openAddProviderSettings}
                                    className="typography-meta group flex w-full items-center gap-1 rounded-md px-2 py-1.5 cursor-pointer hover:bg-interactive-hover/50"
                                >
                                    <span className="flex size-4 items-center justify-center text-muted-foreground">
                                        <Icon name="add" className="size-4 -me-0.5" />
                                    </span>
                                    <span className="font-medium text-foreground">{t('chat.modelControls.addNewProvider')}</span>
                                </button>
                            </div>}
                            <ModelPickerList
                                providers={providers}
                                favoriteModels={favoriteModelsList}
                                recentModels={recentModelsList}
                                searchQuery={desktopModelQuery}
                                onSearchQueryChange={setDesktopModelQuery}
                                onSelect={handleSharedModelSelect}
                                labels={modelPickerLabels}
                                selectedModel={currentProviderId && currentModelId ? { providerID: currentProviderId, modelID: currentModelId } : null}
                                leadingEntry={autoEntry}
                                leadingAction={onRunInParallel ? {
                                    label: t('chat.modelControls.runInParallel'),
                                    icon: <ArrowsMerge className="h-3.5 w-3.5 flex-shrink-0" />,
                                    onSelect: () => {
                                        setModelSelectorOpen(false);
                                        onRunInParallel();
                                    },
                                } : null}
                                hiddenModels={hiddenModels}
                                onActiveKeyDown={handleModelPickerKeyDown}
                                onActiveEntryChange={(entry) => { activeModelPickerEntryRef.current = entry; }}
                                onVariantKey={handleThinkingVariantKey}
                                isFavorite={(entry) => isFavoriteModel(entry.providerID, entry.modelID)}
                                onToggleFavorite={(entry) => toggleFavoriteModel(entry.providerID, entry.modelID)}
                                renderRowEnd={renderRowEnd}
                                renderVersion={modelPickerRenderVersion}
                                onReorderFavorite={(active, over) => reorderFavoriteModel(
                                    active.providerID,
                                    active.modelID,
                                    over.providerID,
                                    over.modelID,
                                )}
                                reorderFavoriteAriaLabel={t('chat.modelControls.reorderFavoriteAria')}
                                reorderFavoriteTitle={t('chat.modelControls.reorderFavoriteTitle')}
                                providerOrder={providerOrder}
                                onReorderProvider={setProviderOrder}
                                reorderProviderTitle={t('chat.modelControls.reorderProviderTitle')}
                                footerContent={(activeEntry) => {
                                    const activeHasThinkingVariants = activeEntry
                                        ? getModelVariantOptions(activeEntry.providerID, activeEntry.modelID).length > 0
                                        : false;

                                    return (
                                        <div className="flex items-center gap-x-2 whitespace-nowrap overflow-hidden">
                                            <span>{t('chat.modelControls.keyboardHintNavigate')}</span>
                                            {!selection && <span>{t('chat.modelControls.keyboardHintSwitchAgent', { shortcut: 'Tab' })}</span>}
                                            {activeHasThinkingVariants ? <span>{t('chat.composer.effort.keyboardHint')}</span> : null}
                                        </div>
                                    );
                                }}
                                maxHeightClassName="max-h-[min(400px,calc(var(--available-height)-4rem))] flex-1"
                                tooltipsEnabled={agentMenuOpen}
                                onEscape={() => setAgentMenuOpen(false)}
                                unavailableProviders={unavailableProviders}
                            />
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : (
                    <button
                        type="button"
                        onClick={isReady ? () => setActiveMobilePanel('model') : undefined}
                        onTouchStart={isReady ? () => handleLongPressStart('model') : undefined}
                        onTouchEnd={isReady ? handleLongPressEnd : undefined}
                        onTouchCancel={isReady ? handleLongPressEnd : undefined}
                        disabled={!isReady}
                        className={cn(
                            'model-controls__model-trigger flex items-center gap-1.5 min-w-0 focus:outline-none',
                            isReady ? 'cursor-pointer hover:bg-transparent hover:opacity-70' : 'opacity-60 cursor-not-allowed',
                            buttonHeight
                        )}
                    >
                        {!modelSelectionReady ? (
                            <>
                                <ReadinessMark unavailable={isUnavailable} className={cn(controlIconSize, 'text-muted-foreground flex-shrink-0')} />
                                <span className="typography-micro font-medium text-muted-foreground min-w-0">
                                    {readinessLabel}
                                </span>
                            </>
                        ) : (
                            <>
                                {isAutoSelected ? (
                                    <Icon name="openchamber" className={cn(controlIconSize, 'flex-shrink-0')} />
                                ) : currentProviderId ? (
                                    <ProviderLogo
                                        providerId={currentProviderId}
                                        className={cn(controlIconSize, 'flex-shrink-0')}
                                    />
                                ) : (
                                    <Icon name="pencil-ai" className={cn(controlIconSize, 'text-muted-foreground')} />
                                )}
                                <span
                                    ref={modelLabelRef}
                                    className={cn(
                                        'model-controls__model-label typography-micro font-medium overflow-hidden min-w-0',
                                        isMobile ? 'max-w-[120px]' : 'max-w-[220px]',
                                    )}
                                >
                                    <span className={cn('marquee-text', isModelLabelTruncated && 'marquee-text--active')}>
                                        {currentModelDisplayName}
                                    </span>
                                </span>
                            </>
                        )}
                    </button>
                )}
                {renderModelTooltipContent()}
            </Tooltip>
        );
    };

    const renderVariantSelector = () => {
        if (!isReady) {
            return null;
        }

        if (isCompact) {
            if (!hasVariants || isAutoSelected) return null;
            const displayVariant = effortLabel(currentVariant ?? engineDefaultEffort ?? undefined);
            const colorClass = currentVariant ? 'text-[color:var(--status-info)]' : 'text-muted-foreground';
            return (
                <button
                    type="button"
                    onClick={() => setActiveMobilePanel('variant')}
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerDownCapture={(event) => {
                        if (event.pointerType === 'touch') event.preventDefault();
                    }}
                    aria-label={t('chat.composer.effort.triggerAria', { level: displayVariant })}
                    className={cn(
                        'model-controls__variant-trigger flex items-center gap-1.5 transition-opacity min-w-0 focus:outline-none',
                        buttonHeight,
                        'cursor-pointer hover:bg-transparent hover:opacity-70',
                    )}
                >
                    <Icon name="brain-ai-3" className={cn(controlIconSize, 'flex-shrink-0', colorClass)} />
                    <span className={cn(
                        'model-controls__variant-label',
                        controlTextSize,
                        'font-medium truncate min-w-0',
                        isMobile && 'max-w-[60px]',
                        colorClass
                    )}>
                        {displayVariant}
                    </span>
                </button>
            );
        }

        let unavailableReason: string | null = null;
        if (isAutoSelected) unavailableReason = t('chat.composer.effort.auto');
        else if (!hasVariants) unavailableReason = t('chat.composer.effort.noLevels', { model: currentModelDisplayName });

        return (
            <EffortControl
                levels={displayVariants}
                selected={currentVariant}
                defaultLevel={engineDefaultEffort}
                unavailableReason={unavailableReason}
                onSelect={handleVariantSelect}
                heightClass={buttonHeight}
                iconSizeClass={controlIconSize}
                textClass={controlTextSize}
            />
        );
    };

    const inlineClassName = cn(
        '@container/model-controls flex items-center min-w-0',
        isMobile && 'w-full',
        className,
    );
    const pickers = (
        <>
            {renderModelSelector()}
            {renderVariantSelector()}
            {isReady && !isMobile && !selection && currentProviderId ? (
                <EngineAccountMenu
                    providerId={currentProviderId}
                    heightClass={buttonHeight}
                    iconSizeClass={controlIconSize}
                    textClass={controlTextSize}
                    isMobile={isMobile}
                />
            ) : null}
        </>
    );

    return (
        <>
            <div className={inlineClassName}>
                {statusBadge ? (
                    <ComposerModelBadge providerId={currentProviderId} modelId={currentModelId} gapClass={inlineGapClass}>
                        {pickers}
                    </ComposerModelBadge>
                ) : (
                    <div className={cn('flex items-center min-w-0 flex-1', inlineGapClass, isMobile && 'overflow-hidden')}>
                        {pickers}
                    </div>
                )}
            </div>

            {renderMobileModelPanel()}
            {renderMobileVariantPanel()}
            {renderMobileModelTooltip()}
        </>
    );

};

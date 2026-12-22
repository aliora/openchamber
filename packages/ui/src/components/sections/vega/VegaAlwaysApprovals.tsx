import React, { useEffect, useState } from 'react';

import { SettingsSection, SETTINGS_FIELD_LABEL_CLASS, SETTINGS_HELPER_CLASS } from '@/components/sections/shared/SettingsSection';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { approvalTypeLabel } from '@/lib/vega/vega-approval-type';
import { fetchVegaAlwaysApprovals, removeVegaAlwaysApproval, type VegaAlwaysApproval } from '@/lib/vega/vega-always-approvals-api';

/** The "always approve" rules given on approval cards, on any device; removing one makes Vega ask again. */
export const VegaAlwaysApprovals: React.FC = () => {
    const { t } = useI18n();
    const [rules, setRules] = useState<VegaAlwaysApproval[] | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [removingId, setRemovingId] = useState<string | null>(null);

    useEffect(() => {
        void fetchVegaAlwaysApprovals().then(setRules, (error: Error) => setLoadError(error.message));
    }, []);

    const remove = async (id: string) => {
        setRemovingId(id);
        try {
            setRules(await removeVegaAlwaysApproval(id));
        } catch (error) {
            toast.error(t('settings.vega.alwaysApprovals.removeFailed', { error: error instanceof Error ? error.message : String(error) }));
        } finally {
            setRemovingId(null);
        }
    };

    return (
        <SettingsSection
            title={t('settings.vega.section.alwaysApprovals')}
            description={t('settings.vega.alwaysApprovals.description')}
            settingsItem="vega.always-approvals"
        >
            {loadError ? (
                <p role="alert" className="typography-meta text-[var(--status-error)]">{t('settings.vega.alwaysApprovals.loadFailed', { error: loadError })}</p>
            ) : null}
            {rules?.length === 0 ? <p className={SETTINGS_HELPER_CLASS}>{t('settings.vega.alwaysApprovals.empty')}</p> : null}
            {rules?.length ? (
                <ul className="space-y-3">
                    {rules.map((rule) => {
                        const label = approvalTypeLabel(rule, t);
                        return (
                            <li key={rule.id} className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <p className={SETTINGS_FIELD_LABEL_CLASS}>
                                        {label}
                                        {rule.irreversible ? <span className="text-[var(--status-error)]">{` · ${t('vega.sheet.irreversible')}`}</span> : null}
                                    </p>
                                    <p dir="auto" title={rule.example} className={`${SETTINGS_HELPER_CLASS} truncate`}>{rule.example}</p>
                                </div>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="shrink-0"
                                    disabled={removingId !== null}
                                    aria-label={`${t('settings.vega.alwaysApprovals.remove')}: ${label}`}
                                    onClick={() => void remove(rule.id)}
                                >
                                    {t('settings.vega.alwaysApprovals.remove')}
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            ) : null}
        </SettingsSection>
    );
};

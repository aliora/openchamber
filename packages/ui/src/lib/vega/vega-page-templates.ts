import { buildHtmlRenderDocument, htmlRenderTheme } from '@/components/chat/message/parts/htmlRender';
import type { Theme } from '@/types/theme';

/** Where the native screen puts a page's HTML; VegaPageView.swift looks for the same text. */
export const VEGA_PAGE_SLOT = '<!--openchamber-page-->';

export type VegaPageTemplates = { light: string; dark: string };

const NATIVE_METRICS = { rem: 16, text: 16, sans: '-apple-system, system-ui, sans-serif', mono: 'ui-monospace, Menlo, monospace' };

/**
 * The chat's page document, with its policy and theme, around an empty slot. The native iOS screen fills it, so
 * a page looks and is confined the same there. It follows the system appearance and needs both themes.
 */
export const buildVegaPageTemplates = (themes: Theme[], lightThemeId: string, darkThemeId: string): VegaPageTemplates => {
  const template = (id: string, variant: 'light' | 'dark') => {
    const theme = themes.find((entry) => entry.metadata.id === id) ?? themes.find((entry) => entry.metadata.variant === variant);
    return theme ? buildHtmlRenderDocument(VEGA_PAGE_SLOT, htmlRenderTheme(theme, NATIVE_METRICS)) : '';
  };
  return { light: template(lightThemeId, 'light'), dark: template(darkThemeId, 'dark') };
};

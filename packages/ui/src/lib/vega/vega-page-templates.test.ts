import { describe, expect, test } from 'bun:test';

import { HTML_RENDER_CONTENT_SECURITY_POLICY } from '@/components/chat/message/parts/htmlRender';
import { getDefaultTheme } from '@/lib/theme/themes';

import { VEGA_PAGE_SLOT, buildVegaPageTemplates } from './vega-page-templates';

describe('buildVegaPageTemplates', () => {
  const light = getDefaultTheme(false);
  const dark = getDefaultTheme(true);
  const templates = buildVegaPageTemplates([light, dark], light.metadata.id, dark.metadata.id);

  test('gives the native screen one slot behind the chat policy in both themes', () => {
    for (const [template, theme] of [[templates.light, light], [templates.dark, dark]] as const) {
      expect(template.split(VEGA_PAGE_SLOT)).toHaveLength(2);
      expect(template.indexOf(HTML_RENDER_CONTENT_SECURITY_POLICY)).toBeGreaterThan(-1);
      expect(template.indexOf(HTML_RENDER_CONTENT_SECURITY_POLICY)).toBeLessThan(template.indexOf(VEGA_PAGE_SLOT));
      expect(template).toContain(`--background:${theme.colors.surface.background}`);
    }
  });

  test('falls back to a theme of the right appearance for an unknown id', () => {
    expect(buildVegaPageTemplates([dark, light], 'gone', 'gone')).toEqual(templates);
  });
});

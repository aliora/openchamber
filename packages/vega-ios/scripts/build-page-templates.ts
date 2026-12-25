// Writes the documents the app draws Vega's pages in: bun packages/vega-ios/scripts/build-page-templates.ts
import { join } from 'node:path';
import { DEFAULT_DARK_THEME_ID, DEFAULT_LIGHT_THEME_ID, themes } from '../../ui/src/lib/theme/themes';
import { buildVegaPageTemplates } from '../../ui/src/lib/vega/vega-page-templates';

const resources = join(import.meta.dir, '../Resources');
const templates = buildVegaPageTemplates(themes, DEFAULT_LIGHT_THEME_ID, DEFAULT_DARK_THEME_ID);
await Bun.write(join(resources, 'page-light.html'), templates.light);
await Bun.write(join(resources, 'page-dark.html'), templates.dark);

// Writes OpenChamber's machine icons into the app's assets: bun packages/vega-ios/scripts/build-machine-icons.ts
import { join } from 'node:path';
import { iconSpriteData } from '../../ui/src/components/icon/sprite';

// The names of a chosen logo, as `ENGINE_ICONS` in packages/ui/src/lib/engineAppearance.ts maps them.
const ICONS = {
  computer: 'computer',
  laptop: 'macbook',
  server: 'server',
  phone: 'smartphone',
  board: 'hard-drive-2',
  cloud: 'cloud',
  database: 'database-2',
  terminal: 'terminal-box',
  code: 'code-box',
  ai: 'brain-ai-3',
} as const;

const assets = join(import.meta.dir, '../Resources/Assets.xcassets');
const info = { author: 'xcode', version: 1 };
for (const [name, sprite] of Object.entries(ICONS)) {
  const folder = `machine-${name}.imageset`;
  const file = `machine-${name}.svg`;
  const drawing = iconSpriteData[sprite].replaceAll('currentColor', '#000000');
  await Bun.write(join(assets, folder, file), `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${drawing}</svg>\n`);
  const contents = {
    images: [{ filename: file, idiom: 'universal' }],
    info,
    properties: { 'preserves-vector-representation': true, 'template-rendering-intent': 'template' },
  };
  await Bun.write(join(assets, folder, 'Contents.json'), `${JSON.stringify(contents, null, 2)}\n`);
}

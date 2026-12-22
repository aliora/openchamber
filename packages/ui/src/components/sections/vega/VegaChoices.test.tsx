import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const { I18nProvider } = await import('@/lib/i18n');
const { VegaBrainModelChoices } = await import('./VegaChoices');

const checkedRadios = (value: 'opus' | 'sonnet') =>
  [...renderToStaticMarkup(
    <I18nProvider>
      <VegaBrainModelChoices value={value} onChange={() => undefined} />
    </I18nProvider>,
  ).matchAll(/aria-checked="(true|false)" [^>]*aria-label="([^"]+)"/g)].map(([, checked, label]) => [label, checked]);

describe('VegaBrainModelChoices', () => {
  test('offers Opus and Sonnet and marks the chosen one', () => {
    expect(checkedRadios('opus')).toEqual([['Opus', 'true'], ['Sonnet', 'false']]);
    expect(checkedRadios('sonnet')).toEqual([['Opus', 'false'], ['Sonnet', 'true']]);
  });
});

import { describe, expect, test } from 'bun:test';

import { LOCALES } from '../runtime';
import { remoteControlI18n } from './remote-control.i18n';

const SAME_AS_ENGLISH = new Set([
  'de engines.remoteControl.status',
  'nl engines.remoteControl.status',
  'pt-BR engines.remoteControl.status',
  'nl engines.remoteControl.account',
  'pl engines.remoteControl.folder',
]);

describe('remote control translations', () => {
  test('every locale has every key, translated, with the English placeholders', () => {
    const english = Object.entries(remoteControlI18n.en);
    for (const locale of LOCALES) {
      const dictionary = new Map<string, string>(Object.entries(remoteControlI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        const text = dictionary.get(key) ?? '';
        expect(text.trim()).toBeTruthy();
        if (locale !== 'en' && !SAME_AS_ENGLISH.has(`${locale} ${key}`)) {
          expect(`${locale} ${key}: ${text}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
        for (const placeholder of englishText.match(/\{\w+\}/g) ?? []) {
          expect(`${locale} ${key}: ${text}`).toContain(placeholder);
        }
      }
    }
  });
});

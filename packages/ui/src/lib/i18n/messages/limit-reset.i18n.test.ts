import { describe, expect, test } from 'bun:test';

import { LOCALES } from '../runtime';
import { limitResetI18n } from './limit-reset.i18n';

describe('limit reset translations', () => {
  test('every locale has every key, translated, with the English placeholders', () => {
    const english = Object.entries(limitResetI18n.en);
    for (const locale of LOCALES) {
      const dictionary = new Map<string, string>(Object.entries(limitResetI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        const text = dictionary.get(key) ?? '';
        expect(text.trim()).toBeTruthy();
        if (locale !== 'en') {
          expect(`${locale} ${key}: ${text}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
        for (const placeholder of englishText.match(/\{\w+\}/g) ?? []) {
          expect(`${locale} ${key}: ${text}`).toContain(placeholder);
        }
      }
    }
  });
});

import { describe, expect, test } from 'bun:test';

import { uiTotpI18n } from './ui-totp.i18n';

const locales = ['en', 'tr', 'de', 'fr', 'es', 'nl', 'pl', 'pt-BR', 'uk', 'ja', 'ko', 'zh-CN', 'zh-TW', 'ar', 'he'] as const;

describe('two-factor translations', () => {
  test('every locale has every key, translated', () => {
    const english = Object.entries(uiTotpI18n.en);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(uiTotpI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        expect(dictionary.get(key)?.trim()).toBeTruthy();
        if (key.endsWith('status.on')) expect(dictionary.get(key)).toContain('{count}');
        if (locale !== 'en') expect(`${locale} ${key}: ${dictionary.get(key)}`).not.toBe(`${locale} ${key}: ${englishText}`);
      }
    }
  });
});

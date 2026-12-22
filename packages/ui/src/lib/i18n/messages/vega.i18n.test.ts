import { describe, expect, test } from 'bun:test';

import { vegaI18n } from './vega.i18n';

const locales = ['en', 'de', 'fr', 'nl', 'es', 'ja', 'pt-BR', 'uk', 'ko', 'pl', 'zh-CN', 'zh-TW', 'tr', 'ar', 'he'] as const;

// Units, the name "Vega" and the words "Host", "Name", "Token", "Online", "Offline" and "subagent" are spelled as in English in several languages.
const MAY_MATCH_ENGLISH = new Set([
  'settings.page.vega.title',
  'settings.vega.host.online',
  'settings.voice.page.vega.model',
  'settings.voice.page.vega.hostLabel',
  'settings.voice.page.vega.hostToken',
  'settings.voice.page.vega.secondsUnit',
  'settings.voice.page.vega.millisecondsUnit',
  'vega.state.offline',
  'vega.engine.gemini',
  'vega.header.host',
  'vega.job.step.agent',
  'vega.duration.seconds',
  'vega.duration.minutes',
  'vega.duration.minutesSeconds',
  'vega.duration.hoursMinutes',
]);

describe('vega translations', () => {
  test('every locale has every key, translated', () => {
    const english = Object.entries(vegaI18n.en);
    for (const locale of locales) {
      const dictionary = new Map<string, string>(Object.entries(vegaI18n[locale]));
      expect([...dictionary.keys()].sort()).toEqual(english.map(([key]) => key).sort());
      for (const [key, englishText] of english) {
        expect(dictionary.get(key)?.trim()).toBeTruthy();
        if (locale !== 'en' && !MAY_MATCH_ENGLISH.has(key)) {
          expect(`${locale} ${key}: ${dictionary.get(key)}`).not.toBe(`${locale} ${key}: ${englishText}`);
        }
      }
    }
  });
});

import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';

import type { VegaMicStatus } from './useVegaSession';
import { VegaCallToggles } from './VegaCallControls';

const render = (micStatus: VegaMicStatus, callActive: boolean, speakerMuted = false) => renderToStaticMarkup(
  <I18nProvider>
    <VegaCallToggles micStatus={micStatus} callActive={callActive} speakerMuted={speakerMuted} onPressMic={() => undefined} onToggleSpeaker={() => undefined}>cube</VegaCallToggles>
  </I18nProvider>,
);

const pressedStates = (html: string) => [...html.matchAll(/aria-pressed="(true|false)"/g)].map((match) => match[1]);

describe('VegaCallToggles', () => {
  test('offers to start talking before a call, without claiming the microphone is muted', () => {
    const html = render('off', false);
    expect(html).toContain('Start talking');
    expect(html).not.toContain('Microphone off');
    expect(pressedStates(html)).toEqual(['true']);
  });

  test('offers mute while the microphone is on and says so once it is muted', () => {
    expect(render('on', true)).toContain('Mute');
    expect(pressedStates(render('on', true))).toEqual(['false', 'true']);
    expect(render('off', true)).toContain('Microphone off');
    expect(pressedStates(render('off', true))).toEqual(['true', 'true']);
  });

  test('shows the speaker as off when Vega is silenced', () => {
    expect(pressedStates(render('on', true, true))).toEqual(['false', 'false']);
  });
});

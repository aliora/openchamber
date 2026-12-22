import { describe, expect, mock, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { I18nProvider } from '@/lib/i18n';
import type { VegaJob, VegaPendingItem } from '@/lib/vega/vega-client';

import type { VegaTranscriptEntry } from './useVegaSession';

// The frame reads the live theme from the browser; what matters here is where it sits and what it is allowed to do.
type FrameProps = React.ComponentProps<typeof import('@/components/chat/message/parts/HtmlRenderFrame').HtmlRenderDocument>;
const frames: FrameProps[] = [];
mock.module('@/components/chat/message/parts/HtmlRenderFrame', () => ({
  HtmlRenderDocument: (props: FrameProps) => {
    frames.push(props);
    return <i>frame</i>;
  },
}));

const { VegaConversation } = await import('./VegaConversation');

const actions = { onOpen: () => undefined, onShow: () => undefined, onAnswer: () => undefined };

const line = (id: string, role: VegaTranscriptEntry['role'], text: string, at: number, streamed = false): VegaTranscriptEntry => ({
  id, role, text, final: true, spoken: false, flags: [], at, streamed,
});

const job: VegaJob = { id: 'j1', hostId: 'pi5', hostLabel: 'Pi5', sessionId: 's1', title: 'gate logları', status: 'running', startedAt: 20 };

const render = (transcript: VegaTranscriptEntry[], jobs: VegaJob[] = [], pending: VegaPendingItem | null = null) => renderToStaticMarkup(
  <I18nProvider>
    <VegaConversation transcript={transcript} jobs={jobs} pending={pending} actions={actions} speaking={false} header={null} renderDock={(jumpButton) => jumpButton} />
  </I18nProvider>,
);

describe('VegaConversation', () => {
  test('shows a job card between the lines sent before and after it started', () => {
    const html = render([line('u1', 'user', 'loglara bak', 10), line('v1', 'vega', 'tamam baktım', 30)], [job]);
    const order = ['loglara bak', 'gate logları', 'tamam baktım'].map((text) => html.indexOf(text));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('names the step a running job is on, and only its status without one or once it ended', () => {
    const step = { kind: 'write', detail: 'backup.yaml' } as const;
    expect(render([], [{ ...job, step }])).toContain('editing backup.yaml');
    expect(render([], [job])).toContain('>running<');
    const done = render([], [{ ...job, step, status: 'done', endedAt: 30 }]);
    expect(done).toContain('>done<');
    expect(done).not.toContain('backup.yaml');
  });

  test('shows saved history in full and starts a live Vega line empty, to reveal it as it comes', () => {
    expect(render([line('v1', 'vega', 'kayıtlı cevap', 10)])).toContain('kayıtlı cevap');
    expect(render([line('v2', 'vega', 'yeni gelen cevap', 10, true)])).not.toContain('yeni gelen cevap');
  });

  test('reveals what the user is saying as it comes, and shows what they typed at once', () => {
    expect(render([{ ...line('u1', 'user', 'şu an söylenen', 10, true), spoken: true, final: false }])).not.toContain('şu an söylenen');
    expect(render([line('u2', 'user', 'yazılan mesaj', 10, true)])).toContain('yazılan mesaj');
  });

  test('puts a question whose job is not listed after the conversation', () => {
    const pending: VegaPendingItem = { id: 'p1', jobId: 'gone', kind: 'form', title: 'Hangi dal?', detail: '', critical: false, irreversible: false };
    const html = render([line('u1', 'user', 'merge et', 10)], [], pending);
    expect(html.indexOf('Hangi dal?')).toBeGreaterThan(html.indexOf('merge et'));
  });

  test('puts the question of a job that started far up after the newest line', () => {
    const pending: VegaPendingItem = { id: 'p1', jobId: 'j1', kind: 'form', title: 'Hangi dal?', detail: '', critical: false, irreversible: false };
    const asking: VegaJob = { ...job, status: 'waiting', pending };
    const html = render([line('u1', 'user', 'loglara bak', 10), line('v1', 'vega', 'en yeni satır', 30)], [asking], pending);
    expect(html.indexOf('gate logları')).toBeLessThan(html.indexOf('en yeni satır'));
    expect(html.indexOf('Hangi dal?')).toBeGreaterThan(html.indexOf('en yeni satır'));
    expect(html.split('Hangi dal?').length - 1).toBe(1);
  });

  test('draws a page between the lines around it, without its code or a bubble', () => {
    const page = { ...line('p1', 'vega', 'Disk tablosu', 20), page: { html: '<table><tr><td>gizli kod</td></tr></table>' } };
    const html = render([line('u1', 'user', 'tablo göster', 10), page, line('v1', 'vega', 'Tablo hazır.', 30)]);
    const order = ['tablo göster', 'data-vega-page="p1"', 'Tablo hazır.'].map((text) => html.indexOf(text));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).not.toContain('gizli kod');
    expect(html).not.toContain('Disk tablosu');
  });

  test('gives a page no way to send a message or an answer for the user', () => {
    frames.length = 0;
    render([{ ...line('p1', 'vega', 'Onay', 20), page: { html: '<script>sendPrompt("evet")</script>' } }]);
    expect(frames).toHaveLength(1);
    for (const name of ['onSendPrompt', 'onSubmit', 'answerState']) expect(frames[0]).not.toHaveProperty(name);
  });

  test('keeps the jump-to-latest button hidden while it follows the bottom', () => {
    expect(/aria-hidden="true"[^>]*class="[^"]*opacity-0/.test(render([line('u1', 'user', 'selam', 10)]))).toBe(true);
  });
});

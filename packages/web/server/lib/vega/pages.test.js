import { describe, expect, it } from 'vitest';
import { isRenderTool, maskPage, pageFromCall, pageProblem, takePage, withPages, withScreens } from './pages.js';

const TABLE = '<table><tr><td>40</td></tr></table>';

describe('Vega pages', () => {
  it('knows the render tool by its bare and its MCP name', () => {
    expect(['openchamber_render', 'mcp__openchamber__openchamber_render'].map(isRenderTool)).toEqual([true, true]);
    expect(['openchamber_render_guide', 'bash', undefined].map(isRenderTool)).toEqual([false, false, false]);
  });

  it('reads the page from every shape the tool accepts', () => {
    expect(pageFromCall({ action: 'render.page', parameters: { widget_code: TABLE, title: ' Diskler ' } })).toEqual({ html: TABLE, title: 'Diskler', waits: false });
    expect(pageFromCall({ html: TABLE, awaitAnswer: true })).toEqual({ html: TABLE, title: '', waits: true });
    expect(pageFromCall(undefined)).toEqual({ html: '', title: '', waits: false });
  });

  it('says in a sentence why a page cannot be shown', () => {
    expect(pageProblem({ html: TABLE })).toBeNull();
    expect(pageProblem({ html: '<svg viewBox="0 0 1 1"><rect/></svg>' })).toBeNull();
    for (const html of ['', '  ', '<div></div>', '<html><head><title>Ad</title></head><body><!-- yok --></body></html>']) {
      expect(pageProblem({ html })).toMatch(/boş/);
    }
    expect(pageProblem({ html: `<p>${'a'.repeat(200_001)}</p>` })).toMatch(/büyük/);
  });

  it('puts a bare SVG in the document the chat uses for one', () => {
    const svg = '<svg viewBox="0 0 1 1"><rect/></svg>';
    expect(maskPage({ html: `<?xml version="1.0"?>${svg}`, title: 'Şema' }).html).toBe(`<!doctype html><html><head></head><body class="oc-svg-widget">${svg}</body></html>`);
    expect(maskPage({ html: `<p>a</p>${svg}`, title: 'Şema' }).html).toBe(`<p>a</p>${svg}`);
  });

  it('takes a page out of a reply, its code fence included, and leaves the words', () => {
    expect(takePage(`Tablo hazır.\n\`\`\`html\n${TABLE}\n\`\`\`\nBu kadar.`)).toEqual({ html: TABLE, text: 'Tablo hazır.\n \nBu kadar.' });
    expect(takePage(`Hazır.<ekran><div><div>a</div></div></ekran>`)).toEqual({ html: '<div><div>a</div></div>', text: 'Hazır.<ekran> </ekran>' });
    expect(takePage('a < b, `<div>` etiketi')).toEqual({ html: '', text: 'a < b, `<div>` etiketi' });
    expect(takePage(undefined)).toEqual({ html: '', text: '' });
  });

  it('hides keys by their format without breaking the script of the page', () => {
    const script = '<script>const key = row.id; const token = next();</script>';
    const page = maskPage({ html: `<h1>Rapor</h1>${script}<p>AIza${'x'.repeat(35)}</p>`, title: '' });
    expect(page).toEqual({ html: `<h1>Rapor</h1>${script}<p>***</p>`, title: 'Rapor' });
  });

  it('gives a snake_case title the spaces and capital people read', () => {
    expect(maskPage({ html: TABLE, title: 'istek_sayıları' }).title).toBe('İstek sayıları');
    expect(maskPage({ html: TABLE, title: 'Boş disk' }).title).toBe('Boş disk');
  });

  it('keeps a history message under the 1 MB an iPhone accepts, dropping the oldest pages', () => {
    const lines = Array.from({ length: 10 }, (_, i) => ({ id: `l${i}`, text: `Sayfa ${i}`, page: { id: String(i) } }));
    const filled = withPages([{ id: 'x', text: 'selam' }, ...lines], () => 'ş'.repeat(100_000));
    expect(filled[0]).toEqual({ id: 'x', text: 'selam' });
    expect(filled.filter((line) => line.page)).toHaveLength(2);
    expect(filled.at(-1).page.html).toHaveLength(100_000);
    expect(filled[1]).toEqual({ id: 'l0', text: 'Sayfa 0 (eski sayfa, artık gösterilmiyor)' });
    expect(Buffer.byteLength(JSON.stringify(filled))).toBeLessThan(1024 * 1024);
  });

  it('keeps the newest texts beside the sentences while they fit in one message', () => {
    const lines = ['a', 'b', 'c'].map((id) => ({ id, screen: id.repeat(90_000) }));
    expect(withScreens(lines).map((line) => Boolean(line.screen))).toEqual([false, true, true]);
    expect(withScreens([{ id: 'x' }])).toEqual([{ id: 'x' }]);
  });
});

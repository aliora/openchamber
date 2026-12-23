import { RENDER_PAGE_MAX_HTML_LENGTH, RENDER_PAGE_MAX_TITLE_LENGTH, renderPageTitleFromHtml } from '../openchamber-control/render-page.js';
import { isString } from '../shared/guards.js';
import { maskKnownKeys, maskSecrets } from './secret-mask.js';

const UNTITLED_PAGE = 'Sayfa';
// The iPhone closes its socket on a message over 1 MB, so the pages of one history message stay well below it.
const HISTORY_PAGE_BYTES = 600_000;

// What the lines of a history show beside their sentences, together; the pages keep the rest of the message.
const HISTORY_SCREEN_BYTES = 200_000;

const PAGE_TAGS = 'html|svg|table|section|article|main|div|style';
const PAGE_BLOCK = new RegExp(`(?:\`\`\`\\w*\\s*)?(?:<!doctype[^>]*>\\s*)?<(${PAGE_TAGS})\\b[^>]*>[\\s\\S]*</\\1\\s*>(?:\\s*\`\`\`)?`, 'i');
const FENCE = /^```\w*\s*|\s*```$/g;
const DRAWS_WITHOUT_TEXT = /<(?:svg|img|canvas|video|picture|script|input|button)\b/i;
const HAS_VISIBLE_BOX = /<[a-z][^>]*\sstyle\s*=|<style\b/i;

const BARE_SVG = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i;
const XML_PROLOG = /^\s*<\?xml[^>]*\?>/i;

/** A bare SVG in the document the chat puts it in (htmlRenderSource in packages/ui), so every app sizes it the same. */
const pageDocument = (html) =>
  BARE_SVG.test(html) ? `<!doctype html><html><head></head><body class="oc-svg-widget">${html.replace(XML_PROLOG, '')}</body></html>` : html;

export const isRenderTool = (name) => /(?:^|_)openchamber_render$/.test(name ?? '');

/** The page a render call carries, whichever of the shapes the tool accepts it came in. */
export const pageFromCall = (input = {}) => {
  const fields = { ...input, ...input.parameters };
  const html = [fields.widget_code, fields.html].find((value) => isString(value) && value.trim()) ?? '';
  return { html, title: isString(fields.title) ? fields.title.trim() : '', waits: fields.awaitAnswer === true };
};

/** HTML the brain wrote into its reply instead of drawing it; it becomes a page, never text or speech. */
export const takePage = (reply) => {
  const block = String(reply ?? '').match(PAGE_BLOCK)?.[0];
  return block ? { html: block.replace(FENCE, ''), text: reply.replace(block, ' ') } : { html: '', text: String(reply ?? '') };
};

const isEmpty = (html) =>
  !DRAWS_WITHOUT_TEXT.test(html)
  && !HAS_VISIBLE_BOX.test(html)
  && !html.replace(/<title\b[\s\S]*?<\/title>|<!--[\s\S]*?-->|<[^>]*>|&nbsp;/gi, '').trim();

/** The sentence that says why a page cannot be shown, or null when it can. */
export const pageProblem = ({ html }) => {
  if (isEmpty(html)) return 'Sayfa boş geldi, gösterecek bir şey yok.';
  if (html.length > RENDER_PAGE_MAX_HTML_LENGTH) return 'Sayfa çok büyük olduğu için gösterilemedi.';
  return null;
};

// The tool asks for a snake_case name; here the title is read by people.
const readable = (title) => title.replace(/_+/g, ' ').trim().replace(/^\p{Ll}/u, (letter) => letter.toLocaleUpperCase('tr'));

export const maskPage = ({ html, title }) => ({
  html: pageDocument(maskKnownKeys(html)),
  title: maskSecrets((readable(title) || renderPageTitleFromHtml(html) || UNTITLED_PAGE).slice(0, RENDER_PAGE_MAX_TITLE_LENGTH)),
});

/** Keeps what the newest lines of a history show beside their sentences, while it fits in one message. */
export const withScreens = (lines) => {
  let left = HISTORY_SCREEN_BYTES;
  return lines
    .toReversed()
    .map(({ screen, ...line }) => {
      left -= Buffer.byteLength(screen ?? '');
      return screen && left >= 0 ? { ...line, screen } : line;
    })
    .reverse();
};

/** Fills the page lines of a history with their HTML, newest first while they fit in one message. */
export const withPages = (lines, readPage) => {
  let left = HISTORY_PAGE_BYTES;
  return lines
    .toReversed()
    .map(({ page, ...line }) => {
      if (!page) return line;
      const html = left > 0 ? readPage(page.id) : null;
      left -= html ? Buffer.byteLength(JSON.stringify(html)) : 0;
      if (!html || left < 0) return { ...line, text: `${line.text} (eski sayfa, artık gösterilmiyor)` };
      return { ...line, page: { html, images: page.images } };
    })
    .reverse();
};

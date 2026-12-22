import React from 'react';

import { clampHtmlRenderHeight } from '@/components/chat/message/parts/htmlRender';
import { HtmlRenderDocument } from '@/components/chat/message/parts/HtmlRenderFrame';
import { Icon } from '@/components/icon/Icon';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n';

/** A taller page is cut here and opens full screen. */
const INLINE_MAX_HEIGHT = 440;
/** A page that still draws nothing this long after it came is called empty. */
const EMPTY_AFTER_MS = 4000;
const EMPTY_BELOW_PX = 8;
const CUT_MASK = 'linear-gradient(to bottom, black calc(100% - 72px), transparent)';

type PageProps = { id: string; title: string; html: string };

/** As tall as the page is at this width, up to the window; the page scrolls inside past that. */
const FullscreenPage: React.FC<PageProps & { initialHeight: number }> = ({ id, title, html, initialHeight }) => {
  const [contentHeight, setContentHeight] = React.useState(initialHeight);
  return (
    <div className="flex min-h-0 flex-col px-5 pb-5">
      <HtmlRenderDocument
        partId={id}
        html={html}
        title={title}
        className="block min-h-0 w-full shrink border-0 bg-transparent"
        style={{ height: Math.ceil(contentHeight) }}
        contained
        onContentHeight={setContentHeight}
      />
    </div>
  );
};

/**
 * A page Vega drew, in the chat's own sandboxed frame. It gets no `onSendPrompt` or `onSubmit`: nothing a page
 * does may speak for the user here, where the next sentence can answer a permission question.
 */
export const VegaPage: React.FC<PageProps> = ({ id, title, html }) => {
  const { t } = useI18n();
  const [contentHeight, setContentHeight] = React.useState(0);
  const [waited, setWaited] = React.useState(false);
  const [fullscreen, setFullscreen] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setWaited(true), EMPTY_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  const empty = waited && contentHeight < EMPTY_BELOW_PX;
  const height = clampHtmlRenderHeight(contentHeight);
  const cut = height > INLINE_MAX_HEIGHT;

  return (
    <div className="relative w-full" data-vega-page={id}>
      {empty ? <p role="status" className="px-1 typography-meta text-muted-foreground">{t('vega.conversation.pageEmpty')}</p> : null}
      {/* The frame keeps its full height and is cut from outside, so it never has a scroll of its own to catch the list's. */}
      <div
        className="overflow-clip"
        style={{ height: empty ? 0 : Math.min(height, INLINE_MAX_HEIGHT), maskImage: cut ? CUT_MASK : undefined, WebkitMaskImage: cut ? CUT_MASK : undefined }}
      >
        <HtmlRenderDocument
          partId={id}
          html={html}
          title={title}
          className="block w-full border-0 bg-transparent"
          style={{ height }}
          onContentHeight={setContentHeight}
        />
      </div>
      {cut ? (
        <button
          type="button"
          onClick={() => setFullscreen(true)}
          aria-label={`${t('chat.htmlRender.fullscreen')}: ${title}`}
          className="absolute inset-0 flex cursor-pointer items-end justify-center"
        >
          <span className="oc-raised flex items-center gap-1.5 rounded-full bg-surface-elevated px-3 py-1.5 typography-meta text-foreground">
            <Icon name="fullscreen" className="size-3.5" />
            {t('chat.htmlRender.fullscreen')}
          </span>
        </button>
      ) : null}
      <Dialog open={fullscreen} onOpenChange={setFullscreen}>
        <DialogContent className="max-w-[min(72rem,100%)] gap-0 overflow-hidden bg-background p-0">
          <DialogTitle className="truncate px-5 py-4 pe-12">{title}</DialogTitle>
          {fullscreen ? <FullscreenPage id={id} title={title} html={html} initialHeight={height} /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
};

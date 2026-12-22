import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { refreshRuntimeUrlAuthToken } from '@/lib/runtime-auth';
import { getRuntimeUrlResolver } from '@/lib/runtime-url';
import type { VegaMedia } from '@/lib/vega/vega-client';

const SWIPE_CLOSE_PX = 80;

/** The broker sends a route on this server; the browser needs it with the URL token, as `img` and `video` send no header. */
const useAuthenticatedUrl = (url: string): string | null => {
  const [source, setSource] = React.useState<string | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    setSource(null);
    void refreshRuntimeUrlAuthToken()
      .catch(() => undefined)
      .then(() => {
        if (cancelled) return;
        const route = new URL(url, window.location.origin);
        setSource(getRuntimeUrlResolver().authenticatedAsset(route.pathname, route.searchParams));
      });
    return () => {
      cancelled = true;
    };
  }, [url]);
  return source;
};

/** A picture full screen or a clip in a player, over everything; closed by the button, Escape, a tap beside it or a swipe down. */
export const VegaMediaViewer: React.FC<{ media: VegaMedia; onClose: () => void }> = ({ media, onClose }) => {
  const { t } = useI18n();
  const source = useAuthenticatedUrl(media.url);
  const [failed, setFailed] = React.useState(false);
  const touchStartY = React.useRef<number | null>(null);

  React.useEffect(() => setFailed(false), [media.id]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={media.caption}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/90 px-4 pb-[calc(1rem+var(--oc-safe-area-bottom,0px))] pt-[calc(3.5rem+var(--oc-safe-area-top,0px))]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onTouchStart={(event) => {
        touchStartY.current = event.touches[0]?.clientY ?? null;
      }}
      onTouchEnd={(event) => {
        const start = touchStartY.current;
        touchStartY.current = null;
        const end = event.changedTouches[0]?.clientY;
        if (start !== null && end !== undefined && end - start > SWIPE_CLOSE_PX) onClose();
      }}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label={t('vega.media.close')}
        className="absolute end-4 top-[calc(0.75rem+var(--oc-safe-area-top,0px))] flex size-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
      >
        <Icon name="close" className="size-5" />
      </button>
      {failed ? (
        <p role="alert" className="typography-ui-label text-white">{t('vega.media.failed')}</p>
      ) : source && media.kind === 'image' ? (
        <img src={source} alt={media.caption} onError={() => setFailed(true)} className="max-h-full min-h-0 max-w-full object-contain" />
      ) : source ? (
        <video src={source} controls autoPlay playsInline onError={() => setFailed(true)} className="max-h-full min-h-0 max-w-full" />
      ) : null}
      <p className="max-w-full truncate typography-meta leading-normal text-white/80">{media.caption}</p>
    </div>
  );
};

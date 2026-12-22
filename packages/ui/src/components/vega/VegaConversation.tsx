import { useReducedMotion } from 'motion/react';
import React from 'react';

import { onFrameScroll } from '@/components/chat/lib/scroll/timelineScrollIntent';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import type { VegaJob, VegaPendingItem } from '@/lib/vega/vega-client';
import { cn } from '@/lib/utils';

import type { VegaTranscriptEntry } from './useVegaSession';
import { VegaJobCard, VegaPendingCard, type VegaJobActions } from './VegaJobCards';
import { VegaPage } from './VegaPage';
import { buildTimeline, followsAfterScroll, glideStep, nextRevealLength, waitingQuestions } from './vega-timeline';

const FLAG_KEYS = {
  ungrounded: 'vega.conversation.flag.ungrounded',
  ungrounded_weak: 'vega.conversation.flag.ungrounded_weak',
  drift: 'vega.conversation.flag.drift',
} as const;

const isKnownFlag = (flag: string): flag is keyof typeof FLAG_KEYS => flag in FLAG_KEYS;

/** Who wrote the line when it is not Gemini itself, and a warning mark when it was flagged. */
const LineLabel: React.FC<{ entry: VegaTranscriptEntry }> = ({ entry }) => {
  const { t } = useI18n();
  const source = entry.source && entry.source !== 'gemini' ? t(`vega.conversation.source.${entry.source}`) : null;
  const warnings = entry.flags.flatMap((flag) => (isKnownFlag(flag) ? [t(FLAG_KEYS[flag])] : []));
  if (!source && warnings.length === 0) return null;
  return (
    <span className="ms-1.5 inline-flex items-center gap-1 align-middle not-italic typography-micro text-muted-foreground">
      {source}
      {warnings.length > 0 ? (
        <span role="img" aria-label={warnings.join('; ')} title={warnings.join('; ')}>
          <Icon name="error-warning" className="size-3.5 text-[var(--status-warning)]" />
        </span>
      ) : null}
    </span>
  );
};

/** The newest letters, which fade in from the right; older ones are plain text. */
const FADING_LETTERS = 12;
/** The length of the `oc-vega-letter` animation. */
const LETTER_FADE_MS = 220;

/** Lines already revealed once, so a remounted conversation does not type them out again. */
const revealedLines = new Set<string>();

/**
 * How much of a live line is shown. Spoken, by Vega or the user, it trails the transcript of the voice;
 * written, it flows at reading pace. Saved history, and everything under reduced motion, shows at once.
 */
const useRevealedLength = (entry: VegaTranscriptEntry, speaking: boolean, animated: boolean): number => {
  const target = entry.text.length;
  const animate = animated && !revealedLines.has(entry.id);
  const [shown, setShown] = React.useState(animate ? 0 : target);
  const spoken = speaking || !entry.final;

  React.useEffect(() => {
    if (!animate) return;
    if (shown >= target) {
      if (entry.final) revealedLines.add(entry.id);
      return;
    }
    let last = performance.now();
    const frame = requestAnimationFrame((now) => {
      setShown((current) => nextRevealLength(current, target, now - last, spoken));
      last = now;
    });
    return () => cancelAnimationFrame(frame);
  }, [animate, entry.final, entry.id, shown, spoken, target]);

  return animate ? Math.min(Math.floor(shown), target) : target;
};

/** Stays true until the last letters have faded in, so finishing a line does not cut their fade short. */
const useLettersFading = (revealing: boolean): boolean => {
  const [fading, setFading] = React.useState(revealing);
  React.useEffect(() => {
    if (revealing) {
      setFading(true);
      return;
    }
    const timer = setTimeout(() => setFading(false), LETTER_FADE_MS);
    return () => clearTimeout(timer);
  }, [revealing]);
  return revealing || fading;
};

/** Keeps a growing bubble's height in a transition, so new lines push it open smoothly. */
const useSmoothHeight = (enabled: boolean) => {
  const innerRef = React.useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = React.useState<number | null>(null);

  React.useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!enabled || !inner) return;
    const observer = new ResizeObserver(() => setHeight(inner.offsetHeight));
    observer.observe(inner);
    return () => observer.disconnect();
  }, [enabled]);

  return { innerRef, style: enabled && height !== null ? { height, transition: 'height 180ms ease-out', overflow: 'hidden' } : undefined };
};

const RevealedText: React.FC<{ text: string; length: number }> = ({ text, length }) => {
  const settled = Math.max(0, length - FADING_LETTERS);
  const fading = Array.from(text.slice(settled, length));
  return (
    <>
      {text.slice(0, settled)}
      {fading.map((letter, offset) => <span key={settled + offset} className="oc-vega-letter">{letter}</span>)}
    </>
  );
};

const UserBubble: React.FC<{ entry: VegaTranscriptEntry }> = ({ entry }) => {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion() ?? false;
  const animated = entry.streamed && entry.spoken && !reduceMotion;
  const length = useRevealedLength(entry, true, animated);
  const revealing = length < entry.text.length || !entry.final;
  const lettersFading = useLettersFading(revealing);
  const smooth = useSmoothHeight(animated);

  return (
    <div className="flex justify-end">
      <div
        className="max-w-[85%] rounded-2xl rounded-ee-sm typography-ui-label text-foreground"
        style={{ ...smooth.style, backgroundColor: 'var(--chat-user-message-bg)' }}
      >
        <div ref={smooth.innerRef} className="px-4 py-2" aria-busy={revealing}>
          {entry.spoken ? <Icon name="mic" className="me-1.5 inline size-3.5 align-[-2px] text-muted-foreground" aria-label={t('vega.conversation.spoken')} /> : null}
          {lettersFading ? <RevealedText text={entry.text} length={length} /> : entry.text}
        </div>
      </div>
    </div>
  );
};

const VegaBubble: React.FC<{ entry: VegaTranscriptEntry; speaking: boolean }> = ({ entry, speaking }) => {
  const reduceMotion = useReducedMotion() ?? false;
  const animated = entry.streamed && !reduceMotion;
  const length = useRevealedLength(entry, speaking, animated);
  const revealing = length < entry.text.length || !entry.final;
  const lettersFading = useLettersFading(revealing);
  const smooth = useSmoothHeight(animated);

  return (
    <div className="flex justify-start">
      <div className="oc-tile max-w-[85%] rounded-2xl rounded-es-sm typography-ui-label text-foreground" style={smooth.style}>
        <div ref={smooth.innerRef} className="whitespace-pre-wrap px-4 py-2" aria-busy={revealing}>
          {lettersFading ? <RevealedText text={entry.text} length={length} /> : entry.text}
          <LineLabel entry={entry} />
        </div>
      </div>
    </div>
  );
};

const NarratorLine: React.FC<{ entry: VegaTranscriptEntry }> = ({ entry }) => (
  <p className="px-1 typography-meta italic text-muted-foreground">
    {entry.text}
    <LineLabel entry={entry} />
  </p>
);

/** Glides along with new content at the bottom until the user scrolls up; reaching the bottom again resumes it. */
const useFollowBottom = (reduceMotion: boolean) => {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const followingRef = React.useRef(true);
  const touchingRef = React.useRef(false);
  const previousTopRef = React.useRef(0);
  const frameRef = React.useRef<number | null>(null);
  const [following, setFollowing] = React.useState(true);

  const setFollows = React.useCallback((next: boolean) => {
    followingRef.current = next;
    setFollowing(next);
  }, []);

  // Shrinking content pulls the list up by itself; its late scroll event must not look like the user scrolling up.
  const forgetLostHeight = React.useCallback(() => {
    const node = scrollRef.current;
    if (node) previousTopRef.current = Math.min(previousTopRef.current, node.scrollHeight - node.clientHeight);
  }, []);

  React.useLayoutEffect(forgetLostHeight);

  const glide = React.useCallback(() => {
    if (frameRef.current !== null) return;
    let last = performance.now();
    const step = (now: number) => {
      frameRef.current = null;
      const node = scrollRef.current;
      if (!node || !followingRef.current || touchingRef.current) return;
      const gap = node.scrollHeight - node.clientHeight - node.scrollTop;
      if (gap < 1) return;
      node.scrollTop += reduceMotion ? gap : glideStep(gap, node.clientHeight, now - last);
      last = now;
      frameRef.current = requestAnimationFrame(step);
    };
    frameRef.current = requestAnimationFrame(step);
  }, [reduceMotion]);

  React.useLayoutEffect(() => {
    const node = scrollRef.current;
    const content = contentRef.current;
    if (!node || !content) return;
    if (followingRef.current) node.scrollTop = node.scrollHeight;
    const observer = new ResizeObserver(() => {
      forgetLostHeight();
      glide();
    });
    observer.observe(node);
    observer.observe(content);
    return () => {
      observer.disconnect();
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    };
  }, [forgetLostHeight, glide]);

  // A wheel or a finger on a page never reaches the list itself.
  React.useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    return onFrameScroll(node, (direction) => {
      if (direction === 'up' && node.scrollTop > 0) setFollows(false);
    });
  }, [setFollows]);

  const setTouching = (touching: boolean) => {
    touchingRef.current = touching;
    if (!touching) glide();
  };

  const scrollProps = {
    onScroll: (event: React.UIEvent<HTMLDivElement>) => {
      const node = event.currentTarget;
      const gap = node.scrollHeight - node.clientHeight - node.scrollTop;
      const next = followsAfterScroll(followingRef.current, node.scrollTop, previousTopRef.current, gap);
      previousTopRef.current = node.scrollTop;
      setFollows(next);
      if (next) glide();
    },
    // A slow wheel moves less per event than the glide does per frame, so the scroll position alone would not show it.
    onWheel: (event: React.WheelEvent<HTMLDivElement>) => {
      if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) setFollows(false);
    },
    onTouchStart: () => setTouching(true),
    onTouchEnd: () => setTouching(false),
    onTouchCancel: () => setTouching(false),
  };

  const jumpToLatest = () => {
    setFollows(true);
    glide();
  };

  return { scrollRef, contentRef, following, scrollProps, jumpToLatest };
};

/** Publishes the real heights of the header and the dock, which the conversation runs behind, as CSS variables. */
const useBarHeights = () => {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const headerRef = React.useRef<HTMLDivElement | null>(null);
  const dockRef = React.useRef<HTMLDivElement | null>(null);

  React.useLayoutEffect(() => {
    const root = rootRef.current;
    const header = headerRef.current;
    const dock = dockRef.current;
    if (!root || !header || !dock) return;
    const measure = () => {
      root.style.setProperty('--vega-header-height', `${header.offsetHeight}px`);
      root.style.setProperty('--vega-dock-height', `${dock.offsetHeight}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(dock);
    return () => observer.disconnect();
  }, []);

  return { rootRef, headerRef, dockRef };
};

/** Lines fade out over this distance before they reach the header or the dock, and rest clear of the fade. */
const EDGE_FADE = '28px';
const CONTENT_TOP = `calc(var(--vega-header-height, 0px) + ${EDGE_FADE})`;
const CONTENT_BOTTOM = `calc(var(--vega-dock-height, 0px) + ${EDGE_FADE})`;
const EDGE_MASK = `linear-gradient(to bottom, transparent var(--vega-header-height, 0px), black ${CONTENT_TOP}, black calc(100% - ${CONTENT_BOTTOM}), transparent calc(100% - var(--vega-dock-height, 0px)))`;

type VegaConversationProps = {
  transcript: VegaTranscriptEntry[];
  jobs: VegaJob[];
  pending: VegaPendingItem | null;
  actions: VegaJobActions;
  speaking: boolean;
  header: React.ReactNode;
  /** What sits over the end of the conversation; it places the button that jumps to the newest line. */
  renderDock: (jumpButton: React.ReactNode) => React.ReactNode;
};

/**
 * The one continuous conversation, newest at the bottom. It fills the page and runs behind the header and the
 * dock, all on the page's own background. The jobs Vega starts sit in it where they began, and every open
 * question comes last, so it never goes unseen.
 */
export const VegaConversation: React.FC<VegaConversationProps> = ({ transcript, jobs, pending, actions, speaking, header, renderDock }) => {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion() ?? false;
  const bars = useBarHeights();
  const follow = useFollowBottom(reduceMotion);
  const timeline = React.useMemo(() => buildTimeline(transcript, jobs), [transcript, jobs]);
  const questions = waitingQuestions(jobs, pending);
  const lastVegaId = [...transcript].reverse().find((entry) => entry.role === 'vega' && !entry.page)?.id;

  return (
    <div ref={bars.rootRef} className="relative min-h-0 flex-1">
      <div
        ref={follow.scrollRef}
        {...follow.scrollProps}
        className="absolute inset-0 overflow-y-auto"
        style={{ maskImage: EDGE_MASK, WebkitMaskImage: EDGE_MASK, scrollPaddingTop: CONTENT_TOP, scrollPaddingBottom: CONTENT_BOTTOM }}
      >
        <div ref={follow.contentRef}>
          <div
            className="mx-auto max-w-3xl px-4 transition-[padding-bottom] duration-200 ease-out motion-reduce:transition-none"
            style={{ paddingTop: CONTENT_TOP, paddingBottom: CONTENT_BOTTOM }}
          >
            {timeline.length === 0 && questions.length === 0 ? (
              <p className="pt-10 text-center typography-ui-label text-muted-foreground">{t('vega.conversation.empty')}</p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {timeline.map((item) => {
                  if (item.kind === 'job') return <VegaJobCard key={item.key} job={item.job} actions={actions} />;
                  const { entry } = item;
                  if (entry.page) return <VegaPage key={item.key} id={entry.id} title={entry.text} html={entry.page.html} />;
                  if (entry.role === 'user') return <UserBubble key={item.key} entry={entry} />;
                  if (entry.role === 'vega') return <VegaBubble key={item.key} entry={entry} speaking={speaking && entry.id === lastVegaId} />;
                  return <NarratorLine key={item.key} entry={entry} />;
                })}
                {questions.map((item) => <VegaPendingCard key={item.id} item={item} actions={actions} />)}
              </div>
            )}
          </div>
        </div>
      </div>
      <div ref={bars.headerRef} className="absolute inset-x-0 top-0">{header}</div>
      <div ref={bars.dockRef} className="pointer-events-none absolute inset-x-0 bottom-0">
        {renderDock(
          <button
            type="button"
            onClick={follow.jumpToLatest}
            aria-label={t('vega.conversation.scrollToLatest')}
            title={t('vega.conversation.scrollToLatest')}
            tabIndex={follow.following ? -1 : 0}
            aria-hidden={follow.following}
            className={cn(
              'oc-raised flex size-9 items-center justify-center rounded-full bg-surface-elevated text-foreground transition-opacity duration-200',
              follow.following ? 'pointer-events-none opacity-0' : 'pointer-events-auto opacity-100',
            )}
          >
            <Icon name="arrow-down" className="size-4" />
          </button>,
        )}
      </div>
    </div>
  );
};

import type { VegaJob, VegaPendingItem } from '@/lib/vega/vega-client';

import type { VegaActivityRow, VegaTranscriptEntry } from './useVegaSession';
import { ACTIVITY_VISIBLE_MS, type VegaDisplayState } from './vega-display';

type VegaTimelineItem =
  | { kind: 'line'; key: string; entry: VegaTranscriptEntry }
  | { kind: 'job'; key: string; job: VegaJob };

/**
 * Lines and job cards in one stream, oldest first. A job sits after the last line sent before it
 * started; both times are the server's clock. A line without a time (an older server) keeps its
 * place right after the line before it.
 */
export const buildTimeline = (transcript: VegaTranscriptEntry[], jobs: VegaJob[]): VegaTimelineItem[] => {
  let previousAt = Number.NEGATIVE_INFINITY;
  const lines = transcript.map((entry) => {
    previousAt = entry.at ?? previousAt;
    return { at: previousAt, item: { kind: 'line', key: `line:${entry.id}`, entry } satisfies VegaTimelineItem };
  });
  const cards = [...jobs]
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((job) => ({ at: job.startedAt, item: { kind: 'job', key: `job:${job.id}`, job } satisfies VegaTimelineItem }));

  const merged: VegaTimelineItem[] = [];
  let next = 0;
  for (const line of lines) {
    while (next < cards.length && cards[next].at < line.at) merged.push(cards[next++].item);
    merged.push(line.item);
  }
  while (next < cards.length) merged.push(cards[next++].item);
  return merged;
};

/**
 * Every open question, once each, for the end of the conversation: a job that asks something may have started
 * far up the list, and a question there would go unseen by someone following the bottom.
 */
export const waitingQuestions = (jobs: VegaJob[], pending: VegaPendingItem | null): VegaPendingItem[] => {
  const items = jobs.flatMap((job) => (job.pending ? [job.pending] : []));
  return pending && !items.some((item) => item.id === pending.id) ? [...items, pending] : items;
};

export type VegaActivityStatus = 'listening' | 'thinking' | 'writing' | 'command' | 'speaking';

/**
 * What the cube says Vega is doing. Speaking wins, then a job's latest edit or shell call while its
 * activity row is still on screen, then the voice state. Offline shows nothing; so do asleep and
 * connecting without a job at work, since the header already says so.
 */
export const deriveActivityStatus = (state: VegaDisplayState, activity: VegaActivityRow[], now: number): VegaActivityStatus | null => {
  if (state === 'offline') return null;
  if (state === 'speaking') return 'speaking';
  const latest = activity.at(-1);
  if (latest && now - latest.receivedAt < ACTIVITY_VISIBLE_MS) {
    if (latest.kind === 'write') return 'writing';
    if (latest.kind === 'command') return 'command';
  }
  if (state === 'thinking' || state === 'listening') return state;
  return null;
};

/** Characters a second for a written answer: about the pace of reading aloud. */
const READING_CHARS_PER_S = 40;
/** A spoken line trails the voice: new transcript text is shown within this long. */
const SPOKEN_CATCH_UP_S = 0.35;
/** A written answer never takes longer than this to appear in full. */
const WRITTEN_MAX_S = 6;

/**
 * How many characters of a line are shown after `elapsedMs` more. Spoken, the shown text chases the
 * transcript Vega's voice produces, so it keeps pace with the audio; written, it flows at a reading pace.
 */
export const nextRevealLength = (shown: number, target: number, elapsedMs: number, spoken: boolean): number => {
  if (shown >= target) return target;
  const gap = target - shown;
  const charsPerSecond = spoken ? gap / SPOKEN_CATCH_UP_S : Math.max(READING_CHARS_PER_S, target / WRITTEN_MAX_S);
  return Math.min(target, shown + Math.max(1, (charsPerSecond * elapsedMs) / 1000));
};

/** Within this many pixels of the end the list counts as at the bottom and follows again. */
const STICK_THRESHOLD_PX = 48;

/**
 * Whether the list keeps following new lines after a scroll, `gap` being the pixels left below. Any move up turns
 * it off, however small, except when shrinking content pushed the list back to its new end. Coming back down to the
 * bottom turns it on. Growing content never moves `scrollTop`, so it cannot turn following off.
 */
export const followsAfterScroll = (following: boolean, scrollTop: number, previousTop: number, gap: number): boolean => {
  if (scrollTop < previousTop - 1) return following && gap <= 1;
  return following || gap < STICK_THRESHOLD_PX;
};

/** The distance left shrinks by this factor every second, whatever the frame rate. */
const GLIDE_RATE = 12;

/** How far the list glides toward its end in this frame. A gap taller than the view is history coming in, and is jumped. */
export const glideStep = (gap: number, viewHeight: number, elapsedMs: number): number => (
  gap > viewHeight ? gap : Math.min(gap, Math.max(1, gap * (1 - Math.exp((-GLIDE_RATE * elapsedMs) / 1000))))
);

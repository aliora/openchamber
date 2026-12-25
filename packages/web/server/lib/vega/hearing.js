import { EventEmitter } from 'node:events';

import { TEXT_MODE_LINE, spokenWords } from './stt.js';

const PARTIAL_TIMEOUT_MS = 4000;
// The microphone sends without a break while a sentence is open; after this long the client is gone, not the service.
const STALLED_MS = 3000;

/** Hears a sentence in one request once it is over, for a service that does not listen along. */
export const batchEar = (stt) => {
  const chunks = [];
  return {
    live: false,
    push: (pcm) => chunks.push(pcm),
    finish: () => stt.transcribe(Buffer.concat(chunks)),
    cancel() {},
  };
};

/**
 * The hearing of a line whose sound comes to this machine, through the stages in their order. A stage that fails
 * while the sentence is being said hands what was said so far to the next one; one that fails after its end hands it
 * to the last stage, the local one, which answers soonest.
 *
 * @param {{ voiceStages: ReturnType<typeof import('./voice-stages.js').createVoiceStages>,
 *   ears: Record<string, { open: (handlers: { onPartial: (text: string) => void, onFail: (error: Error) => void }) => ReturnType<typeof batchEar>,
 *     stt?: { transcribe: (pcm: Buffer, timeoutMs?: number) => Promise<string>, partialsAtOnce?: number } }>,
 *   localStage: string, close?: () => void, now?: () => number, logger?: Pick<Console, 'warn'> }} options
 *   `stt` transcribes the sentence so far when the stage does not listen along.
 */
export function createStagedHearing({ voiceStages, ears, localStage, close = () => {}, now = Date.now, logger = console }) {
  const emitter = new EventEmitter();
  let warned = false;

  const failed = (stage, error) => {
    logger.warn(`[vega] ${stage.label} could not hear:`, error.message);
    voiceStages.failed(stage.id, error);
  };

  const listen = ({ onPartial }) => {
    const chunks = [];
    const tried = new Set();
    let stage = null;
    let ear = null;
    let pushedAt = now();
    let cancelled = false;
    let stopWaiting;
    const cancellation = new Promise((resolve) => (stopWaiting = resolve));

    const openNext = (preferred) => {
      ear = null;
      if (cancelled) return;
      stage = preferred ?? voiceStages.pick(tried);
      if (!stage) return;
      const opened = stage;
      tried.add(opened.id);
      ear = ears[opened.id].open({
        onPartial: (text) => onPartial(spokenWords(text)),
        onFail(error) {
          if (cancelled) return;
          if (now() - pushedAt > STALLED_MS) {
            tried.delete(opened.id);
            ear = null;
            return;
          }
          failed(opened, error);
          openNext();
        },
      });
      for (const chunk of chunks) ear.push(chunk);
    };
    openNext();

    return {
      get live() {
        return Boolean(ear?.live);
      },
      push(pcm) {
        if (cancelled) return;
        pushedAt = now();
        chunks.push(pcm);
        if (ear) ear.push(pcm);
        else openNext();
      },
      /** From here on no service gets anything of the sentence, not even the part another one failed on. */
      cancel() {
        cancelled = true;
        chunks.length = 0;
        ear?.cancel();
        ear = null;
        stopWaiting('');
      },
      /** The sentence's words; '' when nobody could hear it or it was cancelled. */
      async finish() {
        while (ear) {
          const heardBy = stage;
          try {
            const text = await Promise.race([ear.finish(), cancellation]);
            if (cancelled) return '';
            voiceStages.worked(heardBy.id);
            return spokenWords(text);
          } catch (error) {
            if (cancelled) return '';
            failed(heardBy, error);
            openNext(tried.has(localStage) ? undefined : voiceStages.find(localStage));
          }
        }
        if (cancelled) return '';
        logger.warn('[vega] no speech recognition left');
        if (!warned) {
          warned = true;
          emitter.emit('unavailable', { line: TEXT_MODE_LINE });
        }
        return '';
      },
    };
  };

  const batchStt = () => ears[voiceStages.pick()?.id]?.stt;
  return Object.assign(emitter, {
    listen,
    get partialsAtOnce() {
      return batchStt()?.partialsAtOnce ?? 1;
    },
    /** The words of an unfinished sentence, asked for while its stage does not listen along; '' when that fails. */
    async partial(audio) {
      try {
        return spokenWords((await batchStt()?.transcribe(audio, PARTIAL_TIMEOUT_MS)) ?? '');
      } catch (error) {
        logger.warn('[vega] interim speech recognition failed:', error.message);
        return '';
      }
    },
    close,
  });
}

import React from 'react';
import { useReducedMotion } from 'motion/react';

import type { DictationLevelListener } from '@/lib/dictation/use-dictation-audio-source';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

import { AvatarClock, drawAvatar, type AvatarColors } from './vega-avatar-geometry';
import { VEGA_STATE_LABEL_KEY, type VegaDisplayState } from './vega-display';

type SubscribeLevel = (listener: DictationLevelListener) => () => void;

const LEVEL_GAIN = 8;

const readColors = (element: HTMLElement): AvatarColors => {
  const style = getComputedStyle(element);
  return {
    ink: style.color,
    accent: style.getPropertyValue('--primary-base').trim() || style.color,
    dark: document.documentElement.classList.contains('dark'),
  };
};

/**
 * Vega's face: the OpenChamber logo as a cube turning on its vertical axis
 * (the iOS twin is VegaAvatarView.swift). Asleep it rests dim in the logo
 * pose; listening, the roof tiers light with the microphone; thinking, it
 * turns faster and a light walks the tiers. Listening and speaking, it grows
 * and shrinks smoothly with the voice. Reduced motion keeps the pose and the
 * size and changes only the light.
 */
export const VegaAvatar: React.FC<{
  state: VegaDisplayState;
  /** The microphone level while listening, Vega's voice while speaking. */
  subscribeLevel: SubscribeLevel | null;
  className?: string;
}> = ({ state, subscribeLevel, className }) => {
  const { t } = useI18n();
  const reduceMotion = useReducedMotion() ?? false;
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const glowRef = React.useRef<HTMLDivElement | null>(null);
  const bodyRef = React.useRef<HTMLDivElement | null>(null);
  const levelRef = React.useRef(0);
  const stateRef = React.useRef(state);

  React.useEffect(() => {
    stateRef.current = state;
  }, [state]);

  React.useEffect(() => {
    levelRef.current = 0;
    if (!subscribeLevel) return undefined;
    return subscribeLevel((level) => {
      levelRef.current = Math.min(level * LEVEL_GAIN, 1);
    });
  }, [subscribeLevel]);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return undefined;
    const clock = new AvatarClock();
    let colors = readColors(canvas);
    let frame = 0;
    let lastColorRead = 0;

    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      if (now - lastColorRead > 1000) {
        colors = readColors(canvas);
        lastColorRead = now;
      }
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      const current = stateRef.current;
      const yaw = clock.advance(now, current, levelRef.current, reduceMotion);
      levelRef.current *= 0.9;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      drawAvatar(context, {
        width,
        height,
        yaw,
        awake: clock.awake,
        tiers: clock.tiers,
        colors,
      });
      if (glowRef.current) glowRef.current.style.opacity = String(clock.glow * 2.5);
      if (bodyRef.current) bodyRef.current.style.transform = `scale(${clock.scale})`;
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [reduceMotion]);

  return (
    <div
      role="img"
      aria-label={`Vega · ${t(VEGA_STATE_LABEL_KEY[state])}`}
      className={cn('relative aspect-square text-foreground', className)}
    >
      <div ref={bodyRef} className="relative size-full">
        <div
          ref={glowRef}
          aria-hidden
          className="absolute inset-0 rounded-full opacity-0"
          style={{ background: 'radial-gradient(circle closest-side, color-mix(in srgb, var(--primary-base) 40%, transparent), transparent)' }}
        />
        <canvas ref={canvasRef} className="relative size-full" />
      </div>
    </div>
  );
};

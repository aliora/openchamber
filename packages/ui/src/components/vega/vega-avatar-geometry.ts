import type { VegaDisplayState } from './vega-display';

type Vector3 = { x: number; y: number; z: number };
type Face = { corners: Vector3[]; normal: Vector3; roof?: boolean };

const ISOMETRIC_PITCH = Math.atan(1 / Math.SQRT2);
export const REST_YAW = Math.PI / 4;
const TIER_SCALES = [0.8, 0.58, 0.36] as const;
const TIER_REST = [0.12, 0.15, 0.38] as const;
const TIER_LIT = [0.55, 0.48, 0.85] as const;
const ROOF_OPACITY = 0.08;
const LIGHT: Vector3 = { x: -0.5, y: 0.8, z: 0.6 };
// The cube grows by at most this share with the voice; the size eases more slowly than the light, so it never jumps.
const VOICE_GROWTH = 0.22;
const SCALE_EASE_PER_SECOND = 5;
// Waking, falling asleep and every change of light fade over about a quarter second.
const LIGHT_EASE_PER_SECOND = 8;
const ASLEEP_DIM = 0.55;

const ease = (from: number, to: number, delta: number, perSecond: number): number =>
  from + (to - from) * Math.min(delta * perSecond, 1);

const isAsleep = (state: VegaDisplayState): boolean => state === 'asleep' || state === 'offline';

const vec = (x: number, y: number, z: number): Vector3 => ({ x, y, z });

const FACES: Face[] = [
  { corners: [vec(-1, 1, -1), vec(1, 1, -1), vec(1, 1, 1), vec(-1, 1, 1)], normal: vec(0, 1, 0), roof: true },
  { corners: [vec(-1, -1, 1), vec(1, -1, 1), vec(1, 1, 1), vec(-1, 1, 1)], normal: vec(0, 0, 1) },
  { corners: [vec(1, -1, -1), vec(-1, -1, -1), vec(-1, 1, -1), vec(1, 1, -1)], normal: vec(0, 0, -1) },
  { corners: [vec(1, -1, 1), vec(1, -1, -1), vec(1, 1, -1), vec(1, 1, 1)], normal: vec(1, 0, 0) },
  { corners: [vec(-1, -1, -1), vec(-1, -1, 1), vec(-1, 1, 1), vec(-1, 1, -1)], normal: vec(-1, 0, 0) },
];

/** Yaw around the vertical axis, then the isometric tilt toward the viewer. */
const rotate = (point: Vector3, yaw: number): Vector3 => {
  const x = point.x * Math.cos(yaw) + point.z * Math.sin(yaw);
  const z = -point.x * Math.sin(yaw) + point.z * Math.cos(yaw);
  return {
    x,
    y: point.y * Math.cos(ISOMETRIC_PITCH) - z * Math.sin(ISOMETRIC_PITCH),
    z: point.y * Math.sin(ISOMETRIC_PITCH) + z * Math.cos(ISOMETRIC_PITCH),
  };
};

const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

/** Turns per second; thinking speeds up the longer a job runs. */
export const turnSpeed = (state: VegaDisplayState, level: number, thinkingFor: number): number => {
  switch (state) {
    case 'listening': return 0.06 + level * 0.25;
    case 'thinking': return Math.min(0.18 + thinkingFor * 0.02, 0.45);
    case 'speaking': return 0.08 + level * 0.2;
    default: return 0;
  }
};

/** 0…1 light of one roof tier: the voice lights them bottom up, thinking walks a light around them. */
export const tierBrightness = (state: VegaDisplayState, index: number, seconds: number, loudness: number, thinkingFor: number): number => {
  if (state === 'listening' || state === 'speaking') return Math.min(Math.max((loudness - index * 0.28) / 0.3, 0), 1);
  if (state !== 'thinking') return 0;
  const steps = seconds * Math.min(1.5 + thinkingFor * 0.1, 4);
  return Math.floor(steps) % TIER_SCALES.length === index ? 1 : 0.15;
};

/** Keeps the turn, the size and the light continuous across frames, so no state change makes the cube jump. */
export class AvatarClock {
  yaw = REST_YAW;
  smoothedLevel = 0;
  scale = 1;
  /** 0 asleep … 1 awake: dims the cube and turns the tiers from ink to accent. */
  awake = 0;
  glow = 0;
  tiers: number[] = TIER_SCALES.map(() => 0);
  private lastTick: number | null = null;
  private thinkingSince: number | null = null;

  thinkingFor(now: number): number {
    return this.thinkingSince === null ? 0 : (now - this.thinkingSince) / 1000;
  }

  advance(now: number, state: VegaDisplayState, level: number, reduceMotion: boolean): number {
    const delta = Math.min(this.lastTick === null ? 0 : (now - this.lastTick) / 1000, 0.1);
    this.lastTick = now;
    this.smoothedLevel = ease(this.smoothedLevel, level, delta, 12);
    const voiced = !reduceMotion && (state === 'speaking' || state === 'listening');
    this.scale = ease(this.scale, voiced ? 1 + VOICE_GROWTH * this.smoothedLevel : 1, delta, SCALE_EASE_PER_SECOND);
    if (state === 'thinking') this.thinkingSince ??= now;
    else this.thinkingSince = null;
    this.awake = ease(this.awake, isAsleep(state) ? 0 : 1, delta, LIGHT_EASE_PER_SECOND);
    this.glow = ease(this.glow, glowOpacity(state, this.smoothedLevel), delta, LIGHT_EASE_PER_SECOND);
    const thinkingFor = this.thinkingFor(now);
    this.tiers = this.tiers.map((lit, index) =>
      ease(lit, tierBrightness(state, index, now / 1000, this.smoothedLevel, thinkingFor), delta, LIGHT_EASE_PER_SECOND));
    const speed = turnSpeed(state, this.smoothedLevel, thinkingFor);
    if (reduceMotion || speed === 0) {
      const quarter = Math.PI / 2;
      const offset = this.yaw - REST_YAW - Math.round((this.yaw - REST_YAW) / quarter) * quarter;
      this.yaw -= offset * Math.min(delta * 3, 1);
      return this.yaw;
    }
    this.yaw += speed * 2 * Math.PI * delta;
    return this.yaw;
  }
}

/** Strength of the accent glow behind the cube; the voice makes it swell. */
export const glowOpacity = (state: VegaDisplayState, loudness: number): number => {
  if (state === 'speaking' || state === 'listening') return 0.12 + 0.3 * loudness;
  return state === 'thinking' || state === 'connecting' ? 0.12 : 0;
};

export type AvatarColors = { ink: string; accent: string; dark: boolean };

type DrawInput = {
  width: number;
  height: number;
  yaw: number;
  /** 0 asleep … 1 awake, eased by AvatarClock. */
  awake: number;
  /** Eased 0…1 light of each roof tier. */
  tiers: number[];
  colors: AvatarColors;
};

const tracePolygon = (context: CanvasRenderingContext2D, points: { x: number; y: number }[]) => {
  context.beginPath();
  points.forEach((point, index) => (index === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y)));
  context.closePath();
};

export const drawAvatar = (context: CanvasRenderingContext2D, input: DrawInput): void => {
  const { width, height, yaw, awake, tiers, colors } = input;
  const size = Math.min(width, height);
  const scale = (size * 0.45) / Math.sqrt(3);
  const center = { x: width / 2, y: height / 2 };
  const dim = ASLEEP_DIM + (1 - ASLEEP_DIM) * awake;
  const project = (point: Vector3) => {
    const rotated = rotate(point, yaw);
    return { x: center.x + rotated.x * scale, y: center.y - rotated.y * scale };
  };

  context.clearRect(0, 0, width, height);

  const visible = FACES.filter((face) => rotate(face.normal, yaw).z > 0.001);
  context.fillStyle = colors.ink;
  for (const face of visible) {
    const shade = Math.max(0, dot(rotate(face.normal, yaw), LIGHT) / 1.2);
    context.globalAlpha = (face.roof ? ROOF_OPACITY : (colors.dark ? 0.05 : 0.03) + 0.17 * (1 - shade)) * dim;
    tracePolygon(context, face.corners.map(project));
    context.fill();
  }

  TIER_SCALES.forEach((tierScale, index) => {
    const opacity = (TIER_REST[index] + (TIER_LIT[index] - TIER_REST[index]) * tiers[index]) * dim;
    const outline = [vec(-1, 1, -1), vec(1, 1, -1), vec(1, 1, 1), vec(-1, 1, 1)].map((corner) => project(vec(corner.x * tierScale, 1, corner.z * tierScale)));
    const fill = (color: string, share: number) => {
      if (share <= 0) return;
      context.fillStyle = color;
      context.globalAlpha = opacity * share;
      tracePolygon(context, outline);
      context.fill();
    };
    // Ink fades out as the accent fades in, so waking recolours the tiers gradually.
    fill(colors.ink, 1 - awake);
    fill(colors.accent, awake);
  });

  context.globalAlpha = 0.85 * dim;
  context.strokeStyle = colors.ink;
  context.lineWidth = Math.max(1.5, scale * 0.05);
  context.lineJoin = 'round';
  for (const face of visible) {
    tracePolygon(context, face.corners.map(project));
    context.stroke();
  }
  context.globalAlpha = 1;
};

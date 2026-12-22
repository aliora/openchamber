import { describe, expect, test } from 'bun:test';

import { AvatarClock, REST_YAW, glowOpacity, tierBrightness, turnSpeed } from './vega-avatar-geometry';

describe('vega avatar', () => {
  test('asleep and offline stand still, thinking turns faster the longer it runs', () => {
    expect(turnSpeed('asleep', 1, 0)).toBe(0);
    expect(turnSpeed('offline', 1, 0)).toBe(0);
    expect(turnSpeed('thinking', 0, 10)).toBeGreaterThan(turnSpeed('thinking', 0, 0));
    expect(turnSpeed('thinking', 0, 1000)).toBe(0.45);
    expect(turnSpeed('listening', 1, 0)).toBeGreaterThan(turnSpeed('listening', 0, 0));
  });

  test('the voice lights the roof tiers from the bottom up', () => {
    expect([0, 1, 2].map((index) => tierBrightness('listening', index, 0, 0, 0))).toEqual([0, 0, 0]);
    const loud = [0, 1, 2].map((index) => tierBrightness('speaking', index, 0, 0.4, 0));
    expect(loud[0]).toBe(1);
    expect(loud[2]).toBe(0);
  });

  test('thinking lights one tier at a time', () => {
    const lit = [0, 1, 2].filter((index) => tierBrightness('thinking', index, 3.2, 0, 0) === 1);
    expect(lit).toHaveLength(1);
  });

  test('reduced motion keeps the logo pose while the light still changes', () => {
    const clock = new AvatarClock();
    for (let now = 0; now <= 2000; now += 16) clock.advance(now, 'thinking', 0, true);
    expect(Math.abs(clock.yaw - REST_YAW)).toBeLessThan(1e-5);
    expect(tierBrightness('thinking', 0, 0.1, 0, 0)).toBe(1);
  });

  test('the turn never jumps when the state changes', () => {
    const clock = new AvatarClock();
    let previous = clock.advance(0, 'listening', 0, false);
    for (let now = 16; now <= 1000; now += 16) {
      const yaw = clock.advance(now, now < 500 ? 'listening' : 'thinking', 0.5, false);
      expect(yaw - previous).toBeLessThan(0.1);
      previous = yaw;
    }
  });

  test('the voice grows the cube gradually and the size settles back when the voice stops', () => {
    const clock = new AvatarClock();
    clock.advance(0, 'speaking', 1, false);
    clock.advance(16, 'speaking', 1, false);
    expect(clock.scale).toBeGreaterThan(1);
    expect(clock.scale).toBeLessThan(1.05);
    let previous = clock.scale;
    for (let now = 32; now <= 2000; now += 16) {
      clock.advance(now, 'speaking', 1, false);
      expect(clock.scale - previous).toBeLessThan(0.02);
      previous = clock.scale;
    }
    expect(Math.abs(clock.scale - 1.22)).toBeLessThan(0.005);
    for (let now = 2016; now <= 5000; now += 16) clock.advance(now, 'asleep', 0, false);
    expect(Math.abs(clock.scale - 1)).toBeLessThan(0.0005);
  });

  test('reduced motion keeps the size', () => {
    const clock = new AvatarClock();
    for (let now = 0; now <= 1000; now += 16) clock.advance(now, 'speaking', 1, true);
    expect(clock.scale).toBe(1);
  });

  test('waking, falling asleep and the thinking light change gradually', () => {
    const clock = new AvatarClock();
    clock.advance(0, 'asleep', 0, false);
    const states = ['listening', 'thinking', 'speaking', 'asleep'] as const;
    let previous = { awake: clock.awake, glow: clock.glow, tiers: [...clock.tiers] };
    for (let now = 16; now < 4000; now += 16) {
      clock.advance(now, states[Math.floor(now / 1000) % states.length], 0.6, false);
      expect(Math.abs(clock.awake - previous.awake)).toBeLessThan(0.15);
      expect(Math.abs(clock.glow - previous.glow)).toBeLessThan(0.05);
      clock.tiers.forEach((lit, index) => expect(Math.abs(lit - previous.tiers[index])).toBeLessThan(0.15));
      previous = { awake: clock.awake, glow: clock.glow, tiers: [...clock.tiers] };
    }
    expect(clock.awake).toBeLessThan(0.01);
  });

  test('asleep has no glow', () => {
    expect(glowOpacity('asleep', 1)).toBe(0);
    expect(glowOpacity('speaking', 1)).toBeGreaterThan(glowOpacity('speaking', 0));
  });
});

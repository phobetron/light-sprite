import { describe, expect, it } from '@rstest/core';
import { FlickerClock, resolveFlicker, resolveGlow, type FlickerOptions } from '../../src/effects';
import type { Range } from '../../src/math';

const clock = (seed = 42) => new FlickerClock({ seed });
const pulse = { depth: 0.75, dimDuration: 0.125, recoveryDuration: 0.25, steadyDuration: 0.5 };
function advance(effect: FlickerClock, seconds: number) {
  effect.update(seconds);
  return effect.brightness;
}

describe('effect configuration', () => {
  it('defaults to disabled effects and enables sensible defaults explicitly', () => {
    expect(resolveGlow(undefined, 5)).toEqual({ enabled: false, radius: 5, intensity: 0.6, falloff: 4 });
    expect(resolveGlow(true, 5).enabled).toBe(true);
    expect(resolveFlicker(undefined)).toEqual({
      enabled: false, depth: [0.15, 0.35], dimDuration: [0.08, 0.16], recoveryDuration: [0.08, 0.16],
      steadyDuration: 0, burst: { probability: 0, count: [2, 4], interval: 0 }, seed: expect.any(Number),
    });
    expect(resolveFlicker(true).enabled).toBe(true);
  });

  it('preserves options across toggles and merges partial objects', () => {
    const glow = resolveGlow({ radius: 9, intensity: 2, falloff: 3 }, 5);
    expect(resolveGlow(false, 5, glow)).toEqual({ ...glow, enabled: false });
    expect(resolveGlow(true, 5, glow)).toEqual(glow);
    expect(resolveGlow({ intensity: 0 }, 5, glow)).toEqual({ ...glow, intensity: 0 });
    const flicker = resolveFlicker({
      ...pulse, seed: 123, burst: { probability: 0.25, count: [3, 6], interval: 0.1 },
    });
    const off = resolveFlicker(false, flicker);
    expect(off).toEqual({ ...flicker, enabled: false });
    expect(resolveFlicker(true, off)).toEqual(flicker);
    const single = resolveFlicker({ burst: { probability: 0 }, steadyDuration: 0 }, flicker);
    expect(single.burst).toEqual({ probability: 0, count: [3, 6], interval: 0.1 });
    expect(resolveFlicker(single, flicker)).toEqual(single);
  });

  it('accepts constants or ordered ranges and detaches nested settings', () => {
    const pair: [number, number] = [0, 0.5];
    const burst = { interval: pair, count: 3 };
    const effect = resolveFlicker({ depth: pair, steadyDuration: 0.2, burst });
    burst.count = 4;
    pair[1] = 0.1;
    expect(effect.depth).toEqual([0, 0.5]);
    expect(effect.burst).toEqual({ probability: 0, interval: [0, 0.5], count: 3 });
    expect(Object.isFrozen(effect.burst)).toBe(true);
    expect(Object.isFrozen(effect.burst.interval)).toBe(true);
    expect(Object.isFrozen(effect.depth)).toBe(true);
  });

  it('rejects malformed or out-of-domain settings before replacing a running configuration', () => {
    const effect = new FlickerClock(pulse);
    const before = advance(effect, 0.5625);
    const options = effect.options;
    for (const bad of [null, [], [1], [1, 2, 3], [0, 0], [1, 1], [2, 1], [-1, 1], [NaN, 1], [0, Infinity], [0, '1'], -1, NaN, Number.MIN_VALUE, Number.MAX_VALUE]) {
      for (const key of ['dimDuration', 'recoveryDuration', 'steadyDuration']) {
        expect(() => effect.set({ [key]: bad })).toThrow();
      }
      expect(() => effect.set({ burst: { interval: bad as Range } })).toThrow();
    }
    for (const bad of [0, 1, 2.5, 65536, [1, 4], [3, 2], [2, 3.5]]) {
      expect(() => effect.set({ burst: { count: bad as Range } })).toThrow();
    }
    expect(() => effect.set({ burst: false } as unknown as FlickerOptions)).toThrow();
    expect(() => effect.set({ recoveryDuration: 0, dimDuration: 0 })).toThrow();
    expect(() => effect.set({ depth: [0, 1.1] })).toThrow();
    expect(effect.options).toBe(options);
    expect(effect.brightness).toBe(before);
  });

  it('rejects invalid ranges and float32 overflow or positive underflow', () => {
    for (const value of [-1, 0, NaN, Infinity, Number.MAX_VALUE, Number.MIN_VALUE]) {
      expect(() => resolveGlow({ radius: value }, 5)).toThrow();
      expect(() => resolveGlow({ falloff: value }, 5)).toThrow();
    }
    for (const value of [-1, NaN, Infinity, Number.MAX_VALUE]) expect(() => resolveGlow({ intensity: value }, 5)).toThrow();
    for (const value of [-0.1, 1.1, NaN, Infinity]) expect(() => resolveFlicker({ depth: value })).toThrow();
    for (const value of [-0.1, 1.1, NaN, Infinity]) expect(() => resolveFlicker({ burst: { probability: value } })).toThrow();
    for (const value of [-1, 1.5, NaN, Infinity, 0x100000000]) expect(() => resolveFlicker({ seed: value })).toThrow();
    expect(resolveFlicker({ seed: 0xffffffff, depth: 1 }).seed).toBe(0xffffffff);
    expect(resolveGlow({ radius: Math.fround(3.4e38), intensity: 0 }, 5).radius).toBe(Math.fround(3.4e38));
  });
});

describe('flicker phases', () => {
  it('repeats a mechanical triple pulse with exact fixed holds, peaks and intervals', () => {
    const effect = new FlickerClock({ ...pulse, burst: { probability: 1, count: 3, interval: 0.0625 } });
    for (let i = 0; i < 3; i++) {
      expect(advance(effect, 0.5)).toBe(1);
      for (let dip = 0; dip < 3; dip++) {
        if (dip) expect(advance(effect, 0.0625)).toBe(1);
        expect(advance(effect, 0.0625)).toBe(0.625);
        expect(advance(effect, 0.0625)).toBe(0.25);
        expect(advance(effect, 0.125)).toBe(0.625);
        expect(advance(effect, 0.125)).toBe(1);
      }
    }
  });

  it('skips zero-length phases and supports both directions of asymmetry', () => {
    const drop = new FlickerClock({ ...pulse, dimDuration: 0 });
    expect(advance(drop, 0.5)).toBe(0.25);
    expect(advance(drop, 0.125)).toBe(0.625);
    const rise = new FlickerClock({ ...pulse, recoveryDuration: 0 });
    expect(advance(rise, 0.5625)).toBe(0.625);
    expect(advance(rise, 0.0625)).toBe(1);
    const continuous = new FlickerClock({ ...pulse, steadyDuration: 0, burst: { probability: 1, count: 2 } });
    for (let i = 0; i < 4; i++) {
      expect(advance(continuous, 0.125)).toBe(0.25);
      expect(advance(continuous, 0.25)).toBe(1);
    }
  });

  it.each([1, 18, 36])('applies instant transitions on decimal boundaries across %s updates', steps => {
    const fixed = { depth: 1, dimDuration: 0.1, recoveryDuration: 0, steadyDuration: 0.2 };
    const up = new FlickerClock(fixed);
    const down = new FlickerClock({ depth: 1, dimDuration: 0, recoveryDuration: 0.1 });
    for (let i = 0; i < steps; i++) {
      up.update(0.3 / steps);
      down.update(0.3 / steps);
    }
    expect(up.brightness).toBe(1);
    expect(down.brightness).toBe(0);
  });

  it('finishes sampled phases and bursts while applying edits at the next transition', () => {
    const effect = new FlickerClock({ ...pulse, burst: { probability: 1, count: 2 } });
    effect.update(0.25);
    effect.set({ steadyDuration: 1 });
    expect(advance(effect, 0.3125)).toBe(0.625);
    effect.set({ depth: 0.5, dimDuration: 0.25, recoveryDuration: 0.5, burst: { probability: 0 } });
    expect(effect.brightness).toBe(0.625);
    expect(advance(effect, 0.0625)).toBe(0.25);
    expect(advance(effect, 0.25)).toBe(0.625);
    expect(advance(effect, 0.5)).toBe(0.5);
    expect(advance(effect, 0.5)).toBe(1);
    expect(advance(effect, 1)).toBe(1);
    expect(advance(effect, 0.25)).toBe(0.5);
    expect(advance(effect, 0.75)).toBe(1);
  });

  it('resamples all timing bounds, depths and inclusive counts with occasional single dips', () => {
    const effect = new FlickerClock({
      seed: 123, depth: [0.2, 0.6], steadyDuration: [0.2, 0.3],
      dimDuration: [0.03, 0.06], recoveryDuration: [0.07, 0.1],
      burst: { probability: 0.25, count: [3, 5], interval: [0.02, 0.04] },
    });
    const holds: number[] = [], intervals: number[] = [], counts: number[] = [];
    const dims: number[] = [], recoveries: number[] = [], depths: number[] = [];
    let last = 1, start = 0, peak = 0, bright = 0, dips = 0;
    for (let ms = 1; ms <= 200000; ms++) {
      const value = advance(effect, 0.001);
      if (value < 1 && last === 1) {
        const gap = ms - bright;
        if (gap > 100) {
          holds.push(gap);
          if (dips) counts.push(dips);
          dips = 0;
        } else intervals.push(gap);
        start = ms;
        dips++;
      }
      if (value < last) peak = ms;
      if (value === 1 && last < 1) {
        dims.push(peak - start);
        recoveries.push(ms - peak);
        bright = ms;
      }
      if (value > last && ms === peak + 1) depths.push(1 - last);
      last = value;
    }
    for (const [samples, lower, upper] of [
      [holds, 200, 300], [intervals, 20, 40], [dims, 30, 60], [recoveries, 70, 100],
    ] as const) {
      expect(new Set(samples).size).toBeGreaterThan(10);
      expect(samples.every(ms => ms >= lower - 2 && ms <= upper + 2)).toBe(true);
    }
    expect(Math.min(...depths)).toBeCloseTo(0.2, 2);
    expect(Math.max(...depths)).toBeCloseTo(0.6, 2);
    expect(new Set(counts)).toEqual(new Set([1, 3, 4, 5]));
    expect(counts.filter(n => n > 1).length / counts.length).toBeCloseTo(0.25, 1);
  });
});

describe('live flicker transitions', () => {
  const pulse = { dimDuration: 0.25, recoveryDuration: 0.25, steadyDuration: 0, depth: 0.8, seed: 1 };

  it('interrupts a steady hold, fades into the running new pattern, and returns to steady brightness', () => {
    const c = new FlickerClock({ ...pulse, steadyDuration: 30 });
    c.update(1);
    c.set(pulse, { transition: 0.5 });
    expect(c.brightness).toBe(1);
    expect(advance(c, 0.25)).toBeCloseTo(0.6);
    c.set(pulse, { transition: 0.5 });
    expect(advance(c, 0.25)).toBe(1);
    expect(advance(c, 0.25)).toBeCloseTo(0.2);
    c.set(false, { transition: 0.5 });
    expect(c.active).toBe(true);
    expect(c.options.enabled).toBe(false);
    expect(advance(c, 0.25)).toBeCloseTo(0.6);
    expect(advance(c, 0.25)).toBe(1);
    expect(c.active).toBe(false);
  });

  it('starts an interrupted fade from the actual output, rejects invalid timing atomically and supports zero', () => {
    const c = new FlickerClock(false);
    c.set(pulse, { transition: 0.5 });
    const mid = advance(c, 0.25);
    for (const transition of [-1, NaN, Infinity]) expect(() => c.set(false, { transition })).toThrow();
    expect(c.options.depth).toBe(0.8);
    c.set({ depth: 0 }, { transition: 0.25 });
    expect(c.brightness).toBe(mid);
    expect(advance(c, 0.125)).toBeCloseTo((1 + mid) / 2);
    c.set(pulse, { transition: 0 });
    expect(advance(c, 0.25)).toBeCloseTo(0.2);
    c.set(false, { transition: 0 });
    expect(c.brightness).toBe(1);
    expect(c.active).toBe(false);
  });

  it('matches across frame partitions including the end of the fade', () => {
    const a = clock(), b = clock();
    for (const c of [a, b]) {
      c.update(0.15);
      c.set({ depth: [0.5, 0.8], burst: { probability: 1 } }, { transition: 0.3 });
    }
    for (let i = 0; i < 10; i++) {
      a.update(0.125);
      for (let j = 0; j < 8; j++) b.update(1 / 64);
      expect(a.brightness).toBeCloseTo(b.brightness, 10);
    }
  });
});

describe('deterministic effect clock', () => {
  it('starts bright, stays in bounds, and has irregular seed-dependent variation', () => {
    const first = clock(), second = clock(7);
    expect(first.brightness).toBe(1);
    const values: number[] = [];
    let differs = false;
    for (let i = 0; i < 300; i++) {
      first.update(0.05);
      second.update(0.05);
      expect(first.brightness).toBeGreaterThanOrEqual(0.65);
      expect(first.brightness).toBeLessThanOrEqual(1);
      values.push(first.brightness);
      differs ||= first.brightness !== second.brightness;
    }
    expect(differs).toBe(true);
    expect(new Set(values).size).toBeGreaterThan(200);
  });

  it('agrees across binary and decimal cadences', () => {
    const one = clock(), many = clock(), decimal = clock();
    one.update(4);
    for (let i = 0; i < 256; i++) many.update(1 / 64);
    for (let i = 0; i < 240; i++) decimal.update(1 / 60);
    expect(many.brightness).toBeCloseTo(one.brightness, 12);
    expect(decimal.brightness).toBeCloseTo(one.brightness, 12);
    one.update(0.125);
    many.update(0.125);
    decimal.update(0.125);
    expect(many.brightness).toBeCloseTo(one.brightness, 12);
    expect(decimal.brightness).toBeCloseTo(one.brightness, 12);
  });

  it('is smooth on startup and at dim and recovery boundaries', () => {
    const fixed = { dimDuration: 0.5, recoveryDuration: 0.5, depth: 0.5 };
    const initial = new FlickerClock(fixed);
    initial.update(0.00001);
    expect(initial.brightness).toBeCloseTo(1, 12);
    for (let frame = 1; frame < 10; frame++) {
      const left = new FlickerClock(fixed), center = new FlickerClock(fixed), right = new FlickerClock(fixed);
      left.update(frame / 2 - 0.00001);
      center.update(frame / 2);
      right.update(frame / 2 + 0.00001);
      expect(left.brightness).toBeCloseTo(center.brightness, 12);
      expect(right.brightness).toBeCloseTo(center.brightness, 12);
    }
  });

  it('restarts on re-enabling, reseeding or restoring depth', () => {
    const effect = clock();
    const before = advance(effect, 0.4);
    effect.set(false);
    expect(effect.active).toBe(false);
    expect(advance(effect, 100)).toBe(1);
    effect.set(true);
    expect(advance(effect, 0.4)).toBe(before);
    effect.set({ seed: 7 });
    expect(effect.brightness).toBe(1);
    expect(advance(effect, 0.4)).toBe(advance(clock(7), 0.4));
    effect.set({ depth: 0 });
    expect(effect.active).toBe(false);
    expect(effect.brightness).toBe(1);
    effect.set({ depth: 0.35 });
    expect(effect.active).toBe(true);
    expect(effect.brightness).toBe(1);
  });

  it.each([0, 0.25, 1])('crosses many cycles at burst probability %s and bounds huge advances', probability => {
    const options: FlickerOptions = {
      seed: 31, burst: { probability, count: [2, 5], interval: [0, 0.04] }, steadyDuration: [0.01, 0.04],
    };
    const one = new FlickerClock(options), many = new FlickerClock(options);
    for (const value of [-1, NaN, Infinity]) expect(() => one.update(value)).toThrow();
    one.update(4500);
    for (let i = 0; i < 4500; i++) many.update(1);
    for (let i = 0; i < 64; i++) {
      expect(advance(one, 1 / 64)).toBeCloseTo(advance(many, 1 / 64), 7);
    }
    expect(advance(one, Number.MAX_VALUE)).toBeGreaterThanOrEqual(0.65);
    expect(advance(one, 0.125)).toBeLessThanOrEqual(1);
  });
});

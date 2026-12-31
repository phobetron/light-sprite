import { boxObstacle } from '../support/unit/boxObstacle';
import { describe, expect, it } from '@rstest/core';
import { createMovement } from '../../src/movement';
import type { MovementBounds, MovementController, MovementOptions } from '../../src/movement';
import { distanceToBounds, firstObstacleDistance, movementPadding } from '../../src/movementGeometry';
import { certifyMovementCurve, evaluateMovementCurve, movementCurveVelocity, movementCurveSpeedBound } from '../../src/movementCurve';
import { prepareDomain } from '../../src/movementGeometry';
import type { Bounds3, Vec3 } from '../../src/types';

const cube: MovementBounds = { shape: 'cube', center: [0, 0, 0], size: [12, 12, 12] };
const enclosure = { center: [0, 0, 0] as Vec3, radius: 0.2 };
const difference = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
function movement(input: Partial<MovementOptions> = {}, obstacles: readonly Bounds3[] = [], origin: Vec3 = [0, 0, 0]): MovementController {
  return createMovement({ bounds: cube, seed: 1, ...input }, enclosure, origin, obstacles.map(boxObstacle));
}
function safe(controller: MovementController, bounds: MovementBounds, obstacles: readonly Bounds3[]): void {
  const { center, radius, clearance } = controller.sphere;
  expect(clearance).toBeCloseTo(radius * 0.2, 12);
  if (bounds.shape === 'cube') center.forEach((value, i) => expect(Math.abs(value - bounds.center[i]) + radius).toBeLessThan(bounds.size[i] / 2));
  else expect(Math.hypot(...difference(center, bounds.center)) + radius).toBeLessThan(bounds.radius);
  for (const obstacle of obstacles) expect(distanceToBounds(center, obstacle) - radius).toBeGreaterThanOrEqual(clearance);
}

describe('movement safety and curve continuity', () => {
  it('plans identical safe motion when a far obstacle accompanies a nearby box', () => {
    const near = boxObstacle({ min: [2, 2, 2], max: [3, 3, 3] });
    const far = boxObstacle({ min: [1e15, 1e15, 1e15], max: [1e15 + 1, 1e15 + 1, 1e15 + 1] });
    const a = movement({}, [near]), b = movement({}, [near, far]);
    expect(b.plan).toEqual(a.plan);
    for (let frame = 0; frame < 1000; frame++) {
      a.update(0.02);
      b.update(0.02);
      expect(b.position).toEqual(a.position);
      safe(b, cube, [near, far]);
    }
    b.setObstacles([near]);
    expect(b.plan).toEqual(a.plan);
  });

  it('uses exact curve evaluation through updates while isolating snapshots and controllers', () => {
    const local = { center: [1, 2, 3] as Vec3, radius: 0.2 };
    const a = createMovement({ bounds: cube }, local, [-1, -2, -3], []), b = movement({ seed: 31 });
    for (let frame = 0; frame < 2000; frame++) {
      a.update(0.02);
      b.update(0.03);
      const plan = a.plan;
      expect(a.position).toEqual(difference(evaluateMovementCurve(plan.curve, plan.elapsed), local.center));
      (plan.curve.controlPoints[0] as unknown as number[])[0] = Infinity;
      expect(a.plan.curve.controlPoints[0][0]).not.toBe(Infinity);
    }
  });

  it('keeps long seeded cube and ball runs clear of all obstacle faces and rounded corners', () => {
    const obstacles: Bounds3[] = [
      { min: [-1, -2, -1], max: [1, 2, 1] },
      { min: [2, -4, -3], max: [3, 4, -2] },
    ];
    const ball: MovementBounds = { shape: 'sphere', center: [0, 0, 0], radius: 6 };
    for (const bounds of [cube, ball]) {
      const controller = movement({ bounds, seed: 19, speed: 4, distance: 20 }, obstacles, [-2, 0, 0]);
      for (let frame = 0; frame < 10000; frame++) {
        controller.update(0.025);
        safe(controller, bounds, obstacles);
      }
      expect(controller.active).toBe(true);
    }
  });

  it('continues through hundreds of destination changes inside a sealed pocket', () => {
    const walls: Bounds3[] = [
      { min: [-1.5, -2, -2], max: [-1, 2, 2] }, { min: [1, -2, -2], max: [1.5, 2, 2] },
      { min: [-2, -1.5, -2], max: [2, -1, 2] }, { min: [-2, 1, -2], max: [2, 1.5, 2] },
      { min: [-2, -2, -1.5], max: [2, 2, -1] }, { min: [-2, -2, 1], max: [2, 2, 1.5] },
    ];
    const controller = movement({ speed: 10, distance: 10 }, walls);
    let previous = controller.position, previousDirection: Vec3 = [0, 0, 0], turns = 0;
    for (let frame = 0; frame < 8000; frame++) {
      controller.update(0.1);
      safe(controller, cube, walls);
      const delta = difference(controller.position, previous), length = Math.hypot(...delta);
      const direction: Vec3 = delta.map(value => value / length) as unknown as Vec3;
      if (Math.hypot(...difference(direction, previousDirection)) > 0.01) turns++;
      previous = controller.position;
      previousDirection = direction;
      expect(controller.position.every(value => Math.abs(value) < 0.76)).toBe(true);
    }
    expect(turns).toBeGreaterThan(500);
    expect(controller.active).toBe(true);
  });

  it('verifies continuous straight portions, including travel near an obstacle corner', () => {
    const obstacle = boxObstacle({ min: [0, 0, -2], max: [2, 2, 2] });
    const controller = movement({ seed: 41, speed: 2, distance: 8 }, [obstacle], [-0.18, -0.18, 0]);
    let previous = controller.position;
    for (let frame = 0; frame < 5000; frame++) {
      controller.update(0.005);
      const next = controller.position;
      const delta = difference(next, previous), length = Math.hypot(...delta);
      if (length > 0) {
        const direction: Vec3 = delta.map(value => value / length) as unknown as Vec3;
        // Verify each tiny chord against the triangulated box.
        expect(firstObstacleDistance(previous, direction, length, obstacle, 1.2 * enclosure.radius)).toBe(length);
        for (const fraction of [0.2, 0.4, 0.6, 0.8]) {
          const point: Vec3 = previous.map((value, i) => value + delta[i] * fraction) as unknown as Vec3;
          expect(distanceToBounds(point, obstacle)).toBeGreaterThan(1.2 * enclosure.radius);
        }
      }
      safe(controller, cube, [obstacle]);
      previous = next;
    }
  });

  it('certifies full curves, braking reserves, speed and destination spacing through mixed joins', () => {
    const obstacles = [boxObstacle({ min: [0, 0, -2], max: [2, 2, 2] })];
    const controller = movement({ seed: 9, distance: 0.7, stop: { duration: 0 } }, obstacles, [-0.5, -0.5, 0]);
    const pad = movementPadding(cube, enclosure.radius), domain = prepareDomain(cube, enclosure.radius, pad);
    let stops = 0, passes = 0, bends = 0;
    for (let segment = 0; segment < 300; segment++) {
      const plan = controller.plan;
      for (const curve of [plan.curve, plan.tail].filter(value => value !== undefined)) {
        expect(certifyMovementCurve(curve!, domain, obstacles, 1.2 * enclosure.radius + pad)).toBe(true);
        expect(movementCurveSpeedBound(curve!)).toBeLessThanOrEqual(plan.intent.speed + 1e-10);
      }
      expect(Math.hypot(...difference(plan.target, plan.curve.controlPoints[0]))).toBeLessThanOrEqual(0.7 + 1e-10);
      const velocity = movementCurveVelocity(plan.curve, plan.curve.duration);
      const endpointSpeed = Math.hypot(...velocity);
      if (plan.stop) { stops++; expect(endpointSpeed).toBeLessThan(1e-10); }
      else {
        passes++;
        expect(endpointSpeed).toBeGreaterThan(0);
        expect(plan.tail).toBeDefined();
        expect(endpointSpeed).toBeLessThanOrEqual(Math.min(plan.intent.speed, plan.nextIntent.speed));
        const middle = evaluateMovementCurve(plan.curve, plan.curve.duration / 2);
        if (Math.hypot(...difference(middle, plan.curve.controlPoints[0].map((v, i) => (v + plan.target[i]) / 2) as unknown as Vec3)) > 1e-4) bends++;
      }
      // Advance exactly to the logical transition.
      let remaining = plan.curve.duration - plan.elapsed;
      while (remaining > 0) { const step = Math.min(remaining, 0.25); controller.update(step); remaining -= step; }
      const next = controller.plan;
      const incoming = movementCurveVelocity(next.curve, 0);
      incoming.forEach((value, i) => expect(value).toBeCloseTo(velocity[i], 9));
      // A safety brake abandons the obstructed lookahead and plans from rest.
      if (!plan.fallback && !next.fallback) expect(next.target).toEqual(plan.lookahead);
      for (const [curve, end] of [[plan.curve, true], [next.curve, false]] as const) {
        const c = curve.controlPoints, i = end ? 3 : 0;
        const acceleration = c[i].map((value, axis) => 20 * (value - 2 * c[i + 1][axis] + c[i + 2][axis]) / curve.duration ** 2);
        expect(Math.hypot(...acceleration)).toBeLessThan(1e-9);
      }
      safe(controller, cube, obstacles);
    }
    expect(stops).toBeGreaterThan(20);
    expect(passes).toBeGreaterThan(20);
    expect(bends).toBeGreaterThan(20);
  });

  it('consumes its certified braking reserve when continuation fails and resumes after stopping', () => {
    const walls: Bounds3[] = [];
    for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
      const min: [number, number, number] = [-2, -2, -2], max: [number, number, number] = [2, 2, 2];
      min[axis] = sign < 0 ? -1.5 : 1;
      max[axis] = sign < 0 ? -1 : 1.5;
      walls.push({ min, max });
    }
    let fallbacks = 0, resumptions = 0;
    for (let seed = 0; seed < 5; seed++) {
      const controller = movement({ seed, distance: 10, stop: { probability: 0 } }, walls);
      let previous = controller.plan;
      for (let frame = 0; frame < 3000; frame++) {
        // A short reserve can begin and end in the same 250 ms update.
        controller.update(Math.min(0.25, previous.curve.duration - previous.elapsed));
        const current = controller.plan;
        if (current.fallback && !previous.fallback) {
          fallbacks++;
          expect(Math.hypot(...movementCurveVelocity(current.curve, current.curve.duration))).toBeLessThan(1e-10);
          if (previous.tail) expect(current.curve).toEqual(previous.tail);
        }
        if (!current.fallback && previous.fallback) resumptions++;
        safe(controller, cube, walls);
        previous = current;
      }
    }
    expect(fallbacks).toBeGreaterThan(0);
    expect(resumptions).toBeGreaterThan(0);
  });
});

describe('directional influence', () => {
  const point: Vec3 = [4, 0, 0];
  const base = { speed: 1, distance: 1, seed: 7, stop: { probability: 0 } };

  it('biases the first destination and the next heading, with linear radius falloff', () => {
    for (const sign of [-1, 1]) {
      const full = movement({ ...base, influence: { point, strength: sign } });
      expect(full.plan.target[0]).toBeCloseTo(sign, 10);
      expect(full.plan.lookahead[0]).toBeCloseTo(2 * sign, 10);
      const half = movement({ ...base, influence: { point, strength: sign * 0.5 } });
      const limited = movement({ ...base, influence: { point, strength: sign, radius: 8 } });
      expect(half.plan.target).toEqual(limited.plan.target);
      expect(sign * half.plan.target[0]).toBeGreaterThan(sign * movement(base).plan.target[0]);
    }
  });

  it('leaves seeded motion unchanged for zero strength and distant points', () => {
    const free = movement(base);
    const zero = movement({ ...base, influence: { point, strength: 0 } });
    const far = movement(base);
    far.setOptions({ influence: { point: [50, 0, 0], strength: 1, radius: 1 } }, { transition: 0.1 });
    for (let i = 0; i < 250; i++) {
      far.setInfluencePoint([50 + i, 0, 0]);
      zero.setInfluencePoint([0, i, 0]);
      for (const c of [free, zero, far]) c.update(0.05);
      expect(zero.position).toEqual(free.position);
      expect(far.position).toEqual(free.position);
    }
    expect(far.plan).toEqual(free.plan);
  });

  it('copies points, validates edits atomically and supports clearing the influence', () => {
    const input: [number, number, number] = [4, 0, 0];
    const c = movement({ ...base, influence: { point: input, strength: 1 } });
    input[0] = 0;
    const snapshot = c.options.influence!;
    expect(snapshot.point).toEqual(point);
    (snapshot.point as [number, number, number])[0] = -4;
    const before = c.plan;
    for (const strength of [NaN, Infinity, -1.01, 1.01]) {
      expect(() => c.setOptions({ influence: { point, strength } })).toThrow();
    }
    for (const radius of [0, -1, Infinity, NaN]) {
      expect(() => c.setOptions({ influence: { point, strength: 1, radius } })).toThrow();
    }
    expect(() => c.setInfluencePoint([0, 0, NaN])).toThrow();
    expect(c.options.influence?.point).toEqual(point);
    expect(c.plan).toEqual(before);
    c.setOptions({ influence: null }, { transition: 0.1 });
    c.setInfluencePoint(point);
    expect(c.options.influence).toBeNull();
  });

  it('uses the latest point without restarting an active turn or skipping its first frame', () => {
    const a = movement(base), b = movement(base);
    for (const c of [a, b]) c.setOptions({ influence: { point, strength: 1 } }, { transition: 0.25 });
    for (let i = 0; i < 25; i++) {
      a.setInfluencePoint([0, i + 1, 0]);
      a.update(0.01);
      b.update(0.01);
      expect(Math.hypot(...difference(a.position, b.position))).toBeLessThan(1e-10);
    }
    b.setInfluencePoint([0, 25, 0]);
    const start = a.position;
    for (let i = 0; i < 20; i++) {
      const previous = a.position;
      a.update(0.01); b.update(0.01);
      expect(Math.hypot(...difference(a.position, previous))).toBeLessThanOrEqual(0.01000001);
      expect(Math.hypot(...difference(a.position, b.position))).toBeLessThan(1e-9);
    }
    expect(a.position[1] - start[1]).toBeGreaterThan(0.1);
  });

  it('keeps steering finite at coincidence and continuously clear of a wall behind the pointer', () => {
    const wall = boxObstacle({ min: [0.5, -6, -6], max: [0.6, 6, 6] });
    const c = movement({ ...base, influence: { point: [0, 0, 0], strength: 1 } }, [wall]);
    for (let i = 0; i < 600; i++) {
      c.setInfluencePoint([2, Math.sin(i / 30), Math.cos(i / 30)]);
      c.update(1 / 60);
      safe(c, cube, [wall]);
      expect(c.position[0]).toBeLessThan(0.5 - 1.2 * enclosure.radius);
    }
  });
});

describe('movement clocks and configuration', () => {
  const open: MovementBounds = { shape: 'sphere', center: [0, 0, 0], radius: 500 };
  function advance(controller: MovementController, time: number) {
    while (time > 0) {
      const dt = Math.min(0.25, time);
      controller.update(dt);
      time -= dt;
    }
  }

  it('reaches the configured metres per second on a straight cruise at multiple speeds', () => {
    for (const speed of [0.5, 1, 2, 4]) {
      const c = movement({ bounds: open, speed, distance: 2, turnAngle: 0, stop: { probability: 0 } });
      advance(c, c.plan.curve.duration);
      const start = c.position;
      advance(c, 0.5);
      expect(Math.hypot(...difference(c.position, start))).toBeCloseTo(speed / 2, 10);
    }
  });

  it.each([0, 30, 90, 150, 180])('honours fixed spacing and a %s degree heading change in open space', turnAngle => {
    const c = movement({ bounds: open, speed: 1, distance: 2, turnAngle, stop: { probability: 0 } });
    for (let i = 0; i < 20; i++) {
      const { target, curve, lookahead, fallback } = c.plan;
      expect(fallback).toBe(false);
      const incoming = difference(target, curve.controlPoints[0]);
      const outgoing = difference(lookahead, target);
      expect(Math.hypot(...incoming)).toBeCloseTo(2, 10);
      expect(Math.hypot(...outgoing)).toBeCloseTo(2, 10);
      const dot = incoming.reduce((sum, value, j) => sum + value * outgoing[j], 0);
      expect(dot / 4).toBeCloseTo(Math.cos(turnAngle * Math.PI / 180), 10);
      advance(c, curve.duration);
      expect(c.plan.target).toEqual(lookahead);
    }
  });

  it('resamples speed, spacing, turn angle and pause within the supplied bounds', () => {
    const c = movement({ bounds: open, speed: [0.5, 1.5], distance: [0.8, 2], turnAngle: [20, 100],
      stop: { probability: 0.5, duration: [0.2, 0.8] } });
    const pauses = new Set<number>(), speeds = new Set<number>(), distances = new Set<number>(), angles = new Set<number>();
    for (let i = 0; i < 100; i++) {
      const { intent, curve, target, lookahead, fallback } = c.plan;
      expect(fallback).toBe(false);
      const a = difference(target, curve.controlPoints[0]), b = difference(lookahead, target);
      const d = Math.hypot(...a);
      const degrees = Math.acos(a.reduce((sum, value, j) => sum + value * b[j], 0) / d / Math.hypot(...b)) * 180 / Math.PI;
      expect(d).toBeCloseTo(intent.distance, 9);
      expect(d >= 0.8 && d <= 2 && degrees >= 20 && degrees <= 100).toBe(true);
      expect(intent.speed >= 0.5 && intent.speed <= 1.5).toBe(true);
      expect(movementCurveSpeedBound(curve)).toBeLessThanOrEqual(intent.speed + 1e-9);
      speeds.add(intent.speed); distances.add(d); angles.add(degrees);
      advance(c, curve.duration);
      if (intent.stop) {
        expect(intent.pause >= 0.2 && intent.pause <= 0.8).toBe(true);
        pauses.add(intent.pause);
        advance(c, intent.pause);
        expect(Math.hypot(...difference(c.position, target))).toBeLessThan(1e-9);
      } else expect(intent.pause).toBe(0);
    }
    expect(pauses.size).toBeGreaterThan(30);
    expect(pauses.size).toBeLessThan(70);
    for (const values of [speeds, distances, angles]) expect(values.size).toBe(100);
  });

  it('holds for the chosen wall time, freezes on pause and consumes leftover frame time', () => {
    const c = movement({ bounds: open, speed: 3, stop: { probability: 1, duration: 0.5 } });
    const { curve, target } = c.plan;
    advance(c, curve.duration);
    c.update(0.25);
    expect(c.position).toEqual(target);
    expect(c.active).toBe(true);
    c.setOptions(false);
    c.update(1);
    c.setOptions(true);
    c.update(0.125);
    expect(c.position).toEqual(target);
    c.update(0.25);
    expect(c.plan.elapsed).toBeCloseTo(0.125, 10);
    expect(c.position).not.toEqual(target);
  });

  it('detaches nested ranges and preserves the sampled path when a snapshot is reapplied', () => {
    const speed: [number, number] = [0.45, 0.8], duration: [number, number] = [0.2, 0.8];
    const c = movement({ speed, stop: { duration } }), control = movement();
    speed[0] = 0;
    duration[0] = 20;
    expect(c.options).toEqual(control.options);
    for (let frame = 0; frame < 1000; frame++) {
      c.setOptions(c.options);
      c.update(1 / 60);
      control.update(1 / 60);
      expect(c.position).toEqual(control.position);
    }
    c.setOptions({ stop: { probability: 0 } });
    expect(c.options.stop).toEqual({ probability: 0, duration: [0.2, 0.8] });
  });

  it('bounds travel at extreme speeds with short strides and continuous straight joins', () => {
    const c = movement({ distance: 0.01, speed: 100, turnAngle: 0, stop: { probability: 0 } });
    for (let i = 0; i < 10; i++) {
      const { curve, target } = c.plan;
      for (const point of curve.controlPoints) {
        expect(Math.hypot(...difference(point, target))).toBeLessThanOrEqual(0.01 + 1e-10);
      }
      advance(c, curve.duration);
    }
  });

  it('keeps ongoing motion intact through repeated inputs and applies edits on the following leg', () => {
    const config = { bounds: open, speed: 0.5, distance: 1, turnAngle: 60, stop: { probability: 0 } };
    const a = movement(config), b = movement(config);
    for (let i = 0; i < 600; i++) {
      a.setOptions(config);
      a.update(1 / 60);
      b.update(1 / 60);
      expect(a.position).toEqual(b.position);
    }
    const before = a.plan;
    a.setOptions({ speed: 1, distance: 1.5, turnAngle: 45, stop: { probability: 1 } });
    expect(a.plan).toEqual(before);
    advance(a, before.curve.duration - before.elapsed);
    expect(a.plan.intent).toMatchObject({ speed: 1, distance: 1.5, stop: true });
    expect(a.plan.curve.controlPoints[0]).toEqual(before.target);
  });

  it('ramps speed mid-leg, preserves momentum on retarget and ignores identical reactive inputs', () => {
    const c = movement({ bounds: open, speed: 1, distance: 4, turnAngle: 0, stop: { probability: 0 } });
    advance(c, c.plan.curve.duration);
    const start = c.position;
    c.setOptions({ speed: 3 }, { transition: 0.5 });
    expect(c.position).toEqual(start);
    advance(c, 0.25);
    // Integral of smoothstep over the first half is 3/32.
    expect(Math.hypot(...difference(c.position, start))).toBeCloseTo(0.34375, 9);
    const middle = c.position;
    c.setOptions({ speed: 0.5 }, { transition: 0.25 });
    c.update(0.00001);
    expect(Math.hypot(...difference(c.position, middle)) / 0.00001).toBeCloseTo(2, 6);
    c.setOptions({ speed: 0.5 }, { transition: 0.25 });
    c.update(0.24999);
    expect(Math.hypot(...difference(c.position, middle))).toBeCloseTo(0.3125, 9);
    const end = c.position;
    c.update(0.1);
    expect(Math.hypot(...difference(c.position, end))).toBeCloseTo(0.05, 9);
  });

  it('brakes to a pause and starts again from rest, with immediate pause preserving a transition', () => {
    const c = movement({ bounds: open, speed: 2, turnAngle: 0, stop: { probability: 0 } });
    advance(c, c.plan.curve.duration);
    const start = c.position;
    c.setOptions(false, { transition: 0.25 });
    expect(c.active).toBe(true);
    expect(c.options.enabled).toBe(false);
    c.update(0.25);
    expect(c.active).toBe(false);
    expect(Math.hypot(...difference(c.position, start))).toBeCloseTo(0.25, 9);
    const stopped = c.position;
    c.update(0.25);
    expect(c.position).toEqual(stopped);
    c.setOptions(true, { transition: 0.25 });
    c.update(0.125);
    c.setOptions(false);
    const frozen = c.position;
    c.update(0.25);
    expect(c.position).toEqual(frozen);
    c.setOptions(true);
    c.update(0.125);
    expect(Math.hypot(...difference(c.position, stopped))).toBeCloseTo(0.25, 9);
  });

  it('interrupts a long intentional stop and accounts for time after the transition', () => {
    const c = movement({ bounds: open, speed: 1, turnAngle: 0, stop: { probability: 1, duration: 30 } });
    advance(c, c.plan.curve.duration + 1);
    const start = c.position;
    c.setOptions({ speed: 2, stop: { probability: 0 } }, { transition: 0.125 });
    c.update(0.25);
    expect(Math.hypot(...difference(c.position, start))).toBeCloseTo(0.375, 9);
    c.setOptions({ speed: 4 }, { transition: 0 });
    expect(c.plan.intent.speed).toBe(4);
  });

  it('rejects invalid changes atomically and follows the same path across transition frame rates', () => {
    const a = movement({ bounds: open }), b = movement({ bounds: open });
    for (const c of [a, b]) {
      c.update(0.2);
      c.setOptions({ speed: [1, 2], turnAngle: 60 }, { transition: 0.3 });
    }
    for (const transition of [-1, NaN, Infinity]) expect(() => a.setOptions({ speed: 0.1 }, { transition })).toThrow();
    expect(() => a.setOptions({ speed: -1 }, { transition: 0.3 })).toThrow();
    for (let i = 0; i < 100; i++) {
      a.update(0.125);
      for (let j = 0; j < 8; j++) b.update(1 / 64);
      expect(Math.hypot(...difference(a.position, b.position))).toBeLessThan(1e-9);
    }
  });

  it('recertifies the entire pending transition when an obstacle moves into its middle', () => {
    const c = movement({ bounds: open, speed: 1, distance: 5, turnAngle: 0, stop: { probability: 0 } });
    advance(c, c.plan.curve.duration);
    c.setOptions({ speed: 3 }, { transition: 1 });
    const start = c.position;
    const end = c.plan.curve.controlPoints[0];
    const center = start.map((x, i) => (x + end[i]) / 2);
    const obstacle = boxObstacle({ min: center.map(x => x - 0.05) as unknown as Vec3,
      max: center.map(x => x + 0.05) as unknown as Vec3 });
    expect(() => c.setObstacles([obstacle])).toThrow(/certify/);
    expect(c.position).toEqual(start);
    advance(c, 1);
    expect(Math.hypot(...difference(c.position, end))).toBeLessThan(1e-9);
  });

  it('keeps rapid transitions and reversals within the domain and clear of triangle obstacles', () => {
    const wall = boxObstacle({ min: [0.5, -6, -6], max: [0.6, 6, 6] });
    const c = movement({ speed: 2 }, [wall]);
    for (let i = 0; i < 500; i++) {
      c.setOptions({ speed: i % 2 ? 0.5 : 6, turnAngle: i % 2 ? 0 : 160 }, { transition: 0.6 });
      for (let j = 0; j < 8; j++) {
        c.update(1 / 60);
        safe(c, cube, [wall]);
        expect(c.position[0]).toBeLessThan(0.5 - 1.2 * enclosure.radius);
      }
    }
  });

  it('preserves targets, kinematics and randomness during harmless obstacle refresh', () => {
    const a = movement(), b = movement();
    a.update(0.2);
    b.update(0.2);
    const plan = a.plan;
    a.setObstacles([boxObstacle({ min: [20, 20, 20], max: [21, 21, 21] })]);
    expect(a.plan).toEqual(plan);
    for (let frame = 0; frame < 2000; frame++) { a.update(0.02); b.update(0.02); expect(a.position).toEqual(b.position); }
  });

  it('is deterministic across ordinary frame partitions and uint32 seeds', () => {
    for (const seed of [0, 1, 0xffffffff]) {
      const a = movement({ seed }), b = movement({ seed });
      for (let frame = 0; frame < 4000; frame++) {
        a.update(0.02);
        b.update(0.007);
        b.update(0.013);
      }
      a.position.forEach((value, i) => expect(value).toBeCloseTo(b.position[i], 9));
    }
    expect(movement({ seed: 1 }).position).toEqual(movement({ seed: 2 }).position);
    const a = movement({ seed: 1 }), b = movement({ seed: 2 });
    a.update(0.2);
    b.update(0.2);
    expect(a.position).not.toEqual(b.position);
  });

  it('uses the offset enclosing sphere and copies mutable consumer inputs', () => {
    const local = { center: [1, 2, 3] as [number, number, number], radius: 0.2 };
    const bounds = { shape: 'sphere' as const, center: [10, 20, 30] as [number, number, number], radius: 3 };
    const controller = createMovement({ bounds }, local, [9, 18, 27], []);
    local.center[0] = 500;
    bounds.center[0] = 500;
    expect(controller.sphere.center).toEqual([10, 20, 30]);
    for (let frame = 0; frame < 1000; frame++) {
      controller.update(0.02);
      expect(Math.hypot(...difference(controller.sphere.center, [10, 20, 30])) + 0.2).toBeLessThan(3);
      difference(controller.sphere.center, controller.position).forEach((value, i) => expect(value).toBeCloseTo(i + 1, 12));
    }
  });

  it('caps discarded excess time and pauses/resumes without losing options', () => {
    const a = movement({ seed: 78, speed: 2 }), b = movement({ seed: 78, speed: 2 });
    a.update(1000000);
    b.update(0.25);
    expect(a.position).toEqual(b.position);
    const options = a.options, position = a.position;
    a.setOptions(false);
    a.update(10);
    expect(a.active).toBe(false);
    expect(a.position).toEqual(position);
    a.setOptions(true);
    expect(a.options).toEqual(options);
    expect(a.active).toBe(true);
    a.update(0.1);
    expect(a.position).not.toEqual(position);
  });

  it('rejects malformed configuration and invalid poses atomically', () => {
    for (const invalid of [{ speed: [0, 1] }, { speed: [1, Infinity] }, { distance: [0.00000001, 2] },
      { distance: [2, 1] }, { turnAngle: [-1, 45] }, { turnAngle: [20, 181] }, { stop: { duration: [1, 1] } },
      { stop: { probability: -0.01 } }, { stop: null }] as unknown as Partial<MovementOptions>[]) {
      expect(() => movement(invalid)).toThrow();
    }
    for (const options of [{ speed: 0 }, { speed: Number.MIN_VALUE }, { distance: -1 }, { seed: -1 }, { seed: 0.5 }, { seed: 0x100000000 }, { turnAngle: -1 }, { turnAngle: 181 }, { stop: { probability: 1.1 } }, { stop: { duration: -1 } }, { bounds: { shape: 'sphere' as const, center: [0, 0, 0] as Vec3, radius: 0.2 } }]) expect(() => movement(options)).toThrow();
    expect(() => movement({}, [], [6, 0, 0])).toThrow();
    expect(() => movement({}, [{ min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] }])).toThrow();
    const a = movement(), control = movement();
    a.update(0.1);
    control.update(0.1);
    const position = a.position, options = a.options;
    expect(() => a.setOptions({ bounds: { shape: 'sphere', center: [10, 0, 0], radius: 1 } })).toThrow();
    expect(() => a.setOptions({ speed: Number.MIN_VALUE })).toThrow();
    expect(() => a.setPosition([6, 0, 0])).toThrow();
    expect(() => a.setObstacles([boxObstacle({ min: [-1, -1, -1], max: [1, 1, 1] })])).toThrow();
    expect(() => a.update(NaN)).toThrow();
    expect(() => a.update(-1)).toThrow();
    expect(a.position).toEqual(position);
    expect(a.options).toEqual(options);
    a.update(0.1);
    control.update(0.1);
    expect(a.position).toEqual(control.position);
  });
});

describe('movement precision and transactional setters', () => {
  it('moves inward when a valid initial outward random ray rounds onto the padded boundary', () => {
    const bounds: MovementBounds = { shape: 'cube', center: [0, 0, 0], size: [10, 10, 10] };
    const origin: Vec3 = [4.799995231628417, 0, 0];
    const controller = createMovement({ bounds, seed: 1 }, enclosure, origin, []);
    controller.update(0.25);
    expect(controller.position[0]).toBeLessThan(origin[0]);
    for (let frame = 0; frame < 2000; frame++) {
      controller.update(0.025);
      safe(controller, bounds, []);
    }
    expect(controller.active).toBe(true);
  });

  it('skips rounded boundary proposals for multiple pass-through seeds', () => {
    const bounds: MovementBounds = { shape: 'cube', center: [0, 0, 0], size: [10, 10, 10] };
    const origin: Vec3 = [4.799995231628417, 0, 0];
    for (const seed of [11, 26, 39]) {
      const controller = createMovement({ bounds, seed, stop: { probability: 0 } }, enclosure, origin, []);
      controller.update(0.25);
      expect(controller.position[0]).toBeLessThan(origin[0]);
      for (let frame = 0; frame < 1000; frame++) { controller.update(0.025); safe(controller, bounds, []); }
    }
  });

  it('uses a certified startup stop when tiny offset pockets cannot represent pass-through handles', () => {
    const size = 0.400002 + 2 * 1.2e-10;
    const bounds: MovementBounds = { shape: 'cube', center: [0, 0, 0], size: [size, size, size] };
    const local = { center: [1e6, 1e6, 1e6] as Vec3, radius: 0.2 };
    const origin: Vec3 = [-1e6, -1e6, -1e6];
    const controller = createMovement({ bounds, seed: 9, stop: { probability: 0 } }, local, origin, []);
    expect(controller.plan.fallback).toBe(true);
    expect(controller.plan.stop).toBe(true);
    expect(controller.plan.restart).toBeDefined();
    expect(Math.hypot(...difference(controller.plan.target, controller.plan.curve.controlPoints[0]))).toBeGreaterThan(0);
    for (let frame = 0; frame < 100; frame++) { controller.update(0.25); safe(controller, bounds, []); }
    controller.setPosition(origin);
    expect(controller.plan.fallback).toBe(true);
    controller.setOptions({ seed: 8 });
    controller.setOptions({ seed: 9, stop: { probability: 0 } });
    expect(controller.plan.fallback).toBe(true);
  });

  it('rejects travel below the numerical guard before changing settings or random state', () => {
    const controller = movement({}, [], [1, 1, 1]), twin = movement({}, [], [1, 1, 1]);
    controller.update(0.1);
    twin.update(0.1);
    for (const distance of [1e-300, 1e-8]) {
      expect(() => controller.setOptions({ distance, seed: 123 })).toThrow();
      expect(controller.options).toEqual(twin.options);
      expect(controller.position).toEqual(twin.position);
    }
    for (let frame = 0; frame < 2000; frame++) {
      controller.update(0.02);
      twin.update(0.02);
      expect(controller.position).toEqual(twin.position);
    }
  });

  it('keeps every setter atomic when candidate planning itself fails after drawing random values', () => {
    // The offset is supported, but a new pocket's residual room is smaller than
    // the origin's representable increments. Certification fails after proposals.
    const local = { center: [1e6, 1e6, 1e6] as Vec3, radius: 0.2 };
    const origin: Vec3 = [-1e6, -1e6, -1e6];
    const bounds: MovementBounds = { shape: 'cube', center: [0, 0, 0], size: [10, 10, 10] };
    const gap = 1.2 * local.radius + movementPadding(bounds, local.radius) + 5e-12;
    function pocket(center: Vec3): Bounds3[] {
      const walls: Bounds3[] = [];
      for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
        const min = center.map(value => value - 1) as [number, number, number];
        const max = center.map(value => value + 1) as [number, number, number];
        min[axis] = center[axis] + (sign < 0 ? -gap - 0.2 : gap);
        max[axis] = center[axis] + (sign < 0 ? -gap : gap + 0.2);
        walls.push({ min, max });
      }
      return walls;
    }
    for (const setter of ['options', 'position', 'obstacles'] as const) {
      const field = setter === 'position' ? pocket([4, 4, 4]).map(boxObstacle) : [];
      const controller = createMovement({ bounds, seed: 1, distance: 4 }, local, origin, field);
      const twin = createMovement({ bounds, seed: 1, distance: 4 }, local, origin, field);
      controller.update(0.1);
      twin.update(0.1);
      const currentCenter = controller.sphere.center;
      const reject = () => {
        if (setter === 'options') controller.setOptions({ bounds: { shape: 'cube', center: currentCenter, size: [0.40000200001, 0.40000200001, 0.40000200001] }, seed: 123 });
        if (setter === 'position') controller.setPosition([-1e6 + 4, -1e6 + 4, -1e6 + 4]);
        if (setter === 'obstacles') controller.setObstacles(pocket(currentCenter).map(boxObstacle));
      };
      expect(reject).toThrow(/precision/);
      expect(controller.options).toEqual(twin.options);
      expect(controller.position).toEqual(twin.position);
      for (let frame = 0; frame < 1000; frame++) {
        controller.update(0.02);
        twin.update(0.02);
        expect(controller.position).toEqual(twin.position);
      }
    }
  });
});

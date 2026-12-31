import { assertPosition, assertVec3, cross, magnitude as length, subtract, float32, range, same, Sampler, transitionTime, type TransitionOptions, uint32, unitInterval, type Range } from './math';
import { clearsObstacle, firstObstacleDistance, movementPadding, normalizeMovementBounds, pointInDomain, prepareDomain, rayDomainDistance } from './movementGeometry';
import type { MovementBounds, MovementDomain } from './movementGeometry';
import type { TriangleMesh } from './triangleMesh';
import type { Vec3 } from './types';
import { createMovementCurve, createMovementCurveEvaluator, movementCurveVelocity, movementCurveSpeedBound, certifyMovementCurve, remainingMovementCurve, type MovementCurve } from './movementCurve';

export type { MovementBounds } from './movementGeometry';
export interface MovementInfluence {
  /** World-space position of the stimulus. */
  point: Vec3;
  /** Negative repels, positive attracts. Zero leaves wandering unchanged. */
  strength: number;
  /** Optional linear falloff distance in metres. Omit for unlimited reach. */
  radius?: number;
}
export interface MovementOptions {
  /** Bias headings towards or away from a point. Null clears the influence. */
  influence?: MovementInfluence | null;
  bounds: MovementBounds;
  /** Target speed in metres per second. Default: [0.45, 0.8]. Acceleration and turns can reduce it. */
  speed?: Range;
  /** Preferred straight-line spacing of consecutive destinations in metres. Default: [0.8, 2]. */
  distance?: Range;
  /** Preferred heading change at a destination, in degrees from 0 to 180. Default: [20, 110]. */
  turnAngle?: Range;
  stop?: {
    /** Chance of intentionally stopping at each destination. Default: 0.25. */
    probability?: number;
    /** Seconds at rest after an intentional stop. Default: [0.2, 0.8]. */
    duration?: Range;
  };
  /** Unsigned 32-bit seed. Each sprite gets a random seed unless supplied. */
  seed?: number;
}
export interface ResolvedMovement extends Required<MovementOptions> {
  enabled: boolean;
  stop: Readonly<Required<NonNullable<MovementOptions['stop']>>>;
}
export interface MovementSphere { center: Vec3; radius: number; clearance: number }
export interface MovementController {
  readonly position: Vec3;
  readonly active: boolean;
  readonly options: Readonly<ResolvedMovement>;
  readonly sphere: MovementSphere;
  /** Internal planning diagnostics; snapshots cannot mutate the controller. */
  readonly plan: Readonly<Leg>;
  update(deltaSeconds: number): void;
  setPosition(origin: Vec3): void;
  setInfluencePoint(point: Vec3): void;
  setOptions(input: boolean | Partial<MovementOptions>, timing?: TransitionOptions): void;
  setObstacles(obstacles: readonly TriangleMesh[], commit?: boolean): void;
}

const copy = (v: Vec3): Vec3 => [v[0], v[1], v[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
interface TargetIntent { speed: number; distance: number; stop: boolean; pause: number }
interface Leg {
  intent: TargetIntent;
  nextIntent: TargetIntent;
  curve: MovementCurve;
  elapsed: number;
  tail?: MovementCurve;
  restart?: MovementCurve;
  target: Vec3;
  lookahead: Vec3;
  stop: boolean;
  fallback: boolean;
}
const zero: Vec3 = [0, 0, 0];
// Bound the number of planning transitions even for tiny strides at high speed.
const minTravelTime = 0.025;
const scale = (v: Vec3, factor: number): Vec3 => [v[0] * factor, v[1] * factor, v[2] * factor];
const unit = (v: Vec3): Vec3 => scale(v, 1 / length(v));
const positive = (value: number, name: string) => float32(value, name, true);
function angle(value: number): number {
  if (!Number.isFinite(value) || value < 0 || value > 180) throw new RangeError('turnAngle must be in [0, 180]');
  return value;
}
function weight(influence: MovementInfluence | null, origin: Vec3): number {
  if (!influence) return 0;
  const { point, strength, radius } = influence;
  const distance = length(subtract(point, origin));
  return distance ? strength * (radius ? Math.max(0, 1 - distance / radius) : 1) : 0;
}

function resolve(input: Partial<MovementOptions>, previous?: ResolvedMovement): ResolvedMovement {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new RangeError('Movement options are required');
  const {
    influence = previous?.influence ?? null,
    bounds = previous?.bounds, speed = previous?.speed ?? [0.45, 0.8],
    distance = previous?.distance ?? [0.8, 2], turnAngle = previous?.turnAngle ?? [20, 110],
    seed = previous?.seed ?? Math.floor(Math.random() * 2 ** 32), stop = {},
  } = input;
  if (influence !== null) {
    assertPosition(influence.point, 'influence.point');
    if (!Number.isFinite(influence.strength) || Math.abs(influence.strength) > 1) throw new RangeError('influence.strength must be in [-1, 1]');
    if (influence.radius !== undefined) positive(influence.radius, 'influence.radius');
  }
  if (!stop || typeof stop !== 'object' || Array.isArray(stop)) throw new TypeError('Invalid movement.stop');
  const { probability = previous?.stop.probability ?? 0.25, duration = previous?.stop.duration ?? [0.2, 0.8] } = stop;
  return {
    influence: influence && { point: copy(influence.point), strength: influence.strength, radius: influence.radius },
    enabled: true, bounds: normalizeMovementBounds(bounds!), seed: uint32(seed, 'movement.seed'),
    speed: range(speed, 'speed', positive), distance: range(distance, 'distance', positive),
    turnAngle: range(turnAngle, 'turnAngle', angle),
    stop: Object.freeze({ probability: unitInterval(probability, 'stop.probability'), duration: range(duration, 'stop.duration') }),
  };
}
/** Wanders inside the consumer's domain with continuous obstacle clearance. */
export function createMovement(options: MovementOptions, enclosure: { center: Vec3; radius: number }, origin: Vec3, obstacles: readonly TriangleMesh[], timing?: TransitionOptions): MovementController {
  assertVec3(enclosure.center, 'Movement enclosure center');
  const localCenter = copy(enclosure.center);
  const radius = positive(enclosure.radius, 'Movement enclosure radius');
  let settings = resolve(options);
  let field = obstacles;
  let domain: MovementDomain;
  let requiredDistance: number;
  let position = copy(origin);
  const evaluateCurve = createMovementCurveEvaluator();
  let randomState = settings.seed;
  let leg: Leg;
  let waiting = 0;
  let replan = false;
  let lead: MovementCurve | undefined;
  let leadTime = 0;
  let braking = false;
  let steer = false;

  function geometry(next: ResolvedMovement): { domain: MovementDomain; requiredDistance: number } {
    const pad = Math.max(movementPadding(next.bounds, radius), Math.max(...localCenter.map(Math.abs)) * Number.EPSILON * 64);
    if ((typeof next.distance === 'number' ? next.distance : next.distance[0]) <= pad) throw new RangeError('Movement distance must exceed the bounds numerical padding');
    const requiredDistance = 1.2 * radius + pad;
    const domain = prepareDomain(next.bounds, radius, pad);
    return { domain, requiredDistance };
  }
  function validate(nextOrigin: Vec3, nextDomain: MovementDomain, nextField: readonly TriangleMesh[], clearance: number): Vec3 {
    assertVec3(nextOrigin, 'Movement position');
    const center = add(nextOrigin, localCenter);
    if (!pointInDomain(nextDomain, center)) throw new RangeError('Movement enclosure must fit strictly inside its bounds');
    if (nextField.some(box => !clearsObstacle(center, box, clearance))) throw new RangeError('Movement enclosure violates obstacle clearance');
    return center;
  }
  ({ domain, requiredDistance } = geometry(settings));

  // Keep the candidate's random state private until its path and braking reserve are certified.
  function prepareLeg(nextOrigin: Vec3, next: ResolvedMovement, nextDomain: MovementDomain, clearance: number,
    state: number, startVelocity: Vec3 = zero, previous?: Leg, transition = 0, retries = 3): { leg: Leg; randomState: number; lead?: MovementCurve } {
    const origin = validate(nextOrigin, nextDomain, field, clearance);
    const sampler = new Sampler(state);
    function intent(): TargetIntent {
      const stop = sampler.chance(next.stop.probability);
      return { speed: sampler.sample(next.speed), distance: sampler.sample(next.distance), stop,
        pause: stop ? sampler.sample(next.stop.duration) : 0 };
    }
    function randomDirection(): Vec3 {
      const z = 2 * sampler.random() - 1, azimuth = 2 * Math.PI * sampler.random(), radial = Math.sqrt(1 - z * z);
      return [radial * Math.cos(azimuth), radial * Math.sin(azimuth), z];
    }
    // A perpendicular chosen around the incoming heading fixes the turn angle
    // without privileging a world axis.
    function turn(incoming: Vec3): Vec3 {
      const radians = sampler.sample(next.turnAngle) * Math.PI / 180;
      const normal = cross(incoming, randomDirection());
      return length(normal) ? add(scale(incoming, Math.cos(radians)), scale(unit(normal), Math.sin(radians))) : incoming;
    }
    function bias(point: Vec3, heading: Vec3, stride: number): Vec3 {
      let w = weight(next.influence, point);
      if (!w) return heading;
      const delta = subtract(next.influence!.point, point);
      // Fade attraction within one stride to avoid oscillating through the point.
      if (w > 0) w *= Math.min(1, length(delta) / stride);
      const mixed = add(scale(heading, 1 - Math.abs(w)), scale(unit(delta), w));
      return length(mixed) > 1e-8 ? unit(mixed) : heading;
    }
    function prefix(point: Vec3, direction: Vec3, distance: number): number {
      let result = Math.min(distance, rayDomainDistance(nextDomain, point, direction));
      for (const mesh of field) result = Math.min(result, firstObstacleDistance(point, direction, result, mesh, clearance));
      return result;
    }
    // Round through the consumer's origin representation before certifying.
    const rounded = (center: Vec3): Vec3 => add(subtract(center, localCenter), localCenter);
    function ray(point: Vec3, direction: Vec3, distance: number): Vec3 {
      const free = prefix(point, direction, distance);
      return rounded(add(point, scale(direction, free < distance ? free * 0.8 : distance)));
    }
    const current = previous && !replan ? previous.nextIntent : intent();
    const following = intent();
    const { speed, distance, stop } = current;
    const valid = (point: Vec3) => pointInDomain(nextDomain, point) && field.every(mesh => clearsObstacle(point, mesh, clearance));
    const accepted = (curve: MovementCurve) => movementCurveSpeedBound(curve) <= speed * (1 + 1e-12) &&
      certifyMovementCurve(curve, nextDomain, field, clearance);
    const directions: Vec3[] = [];
    if (!previous) {
      directions.push(randomDirection(), randomDirection(), randomDirection(), unit(subtract(nextDomain.center, origin)));
      for (let axis = 0; axis < 3; axis++) for (const sign of [-1, 1]) {
        const direction: [number, number, number] = [0, 0, 0]; direction[axis] = sign; directions.push(direction);
      }
    } else {
      directions.push(replan ? turn(unit(subtract(origin, previous.curve.controlPoints[0]))) : unit(subtract(previous.lookahead, origin)));
    }
    if (transition && length(startVelocity)) {
      const forward = unit(startVelocity);
      directions.unshift(same(next.turnAngle, settings.turnAngle) ? forward : turn(forward));
    }
    // Bias the first choice. Keep alternate escape routes available if blocked.
    if (!previous || replan) directions[0] = bias(origin, directions[0], distance);
    // In a narrow pocket a pass-through handle may not fit. Try the
    // same candidates from rest with a certified stop and straight return.
    const fallbackAllowed = !transition && !previous && !length(startVelocity);
    for (let i = 0; i < directions.length * (fallbackAllowed ? 2 : 1); i++) {
      const fallback = i >= directions.length;
      const direction = directions[i % directions.length];
      if (!direction.every(Number.isFinite)) continue;
      let start = origin, entry = startVelocity;
      let lead: MovementCurve | undefined;
      if (transition) {
        // With this displacement the velocity interpolates smoothly between
        // the two tangents. Certify the connector as well as the new leg.
        entry = next.enabled ? scale(direction, speed) : zero;
        start = rounded(add(origin, scale(add(startVelocity, entry), transition / 2)));
        if (!pointInDomain(nextDomain, start)) continue;
        lead = createMovementCurve(origin, start, startVelocity, entry, transition);
        if (!certifyMovementCurve(lead, nextDomain, field, clearance)) continue;
      }
      const target = previous && !replan ? previous.lookahead : ray(start, direction, distance);
      const delta = subtract(target, start), chord = length(delta);
      if (!chord || !valid(target)) continue;
      const incoming = unit(delta);
      let outgoing = fallback ? scale(incoming, -1) : bias(target, turn(incoming), following.distance);
      let lookahead = fallback ? start : ray(target, outgoing, following.distance);
      // Avoid repeatedly shrinking a stride against a wall or a branch.
      if (!fallback && length(subtract(lookahead, target)) < following.distance * 0.5) {
        for (let retry = 0; retry < 3; retry++) {
          const alternative = retry ? randomDirection() : turn(incoming);
          const point = ray(target, alternative, following.distance);
          if (length(subtract(point, target)) > length(subtract(lookahead, target))) {
            outgoing = alternative;
            lookahead = point;
          }
        }
      }
      const clearanceAhead = length(subtract(lookahead, target));
      if (!clearanceAhead || !valid(lookahead)) continue;
      const bisector = add(incoming, outgoing);
      const alignment = length(bisector) / 2;
      const heading = alignment > 1e-8 ? unit(bisector) : zero;
      const joinSpeed = stop || alignment <= 1e-8 ? 0 :
        Math.min(speed, following.speed, chord / minTravelTime, clearanceAhead / minTravelTime) * alignment;
      const endVelocity = scale(heading, joinSpeed);
      let tail: MovementCurve | undefined;
      if (joinSpeed) {
        // A straight quintic brake with hull velocities [v,v,0,0,0] covers 2/5 vT.
        const reserve = prefix(target, heading, Math.min(chord, clearanceAhead, joinSpeed * 0.4)) / 2;
        const end = rounded(add(target, scale(heading, reserve)));
        if (!reserve || !length(subtract(end, target))) continue;
        tail = createMovementCurve(target, end, endVelocity, zero, 2.5 * reserve / joinSpeed);
        if (!accepted(tail)) continue;
      }
      // A constant-speed straight leg takes distance / speed. Allow extra
      // time for acceleration and turns, checking the full velocity curve.
      let duration = Math.max(minTravelTime, chord / speed);
      for (let attempt = 0; attempt < 3; attempt++) {
        const curve = createMovementCurve(start, target, entry, endVelocity, duration);
        const ratio = movementCurveSpeedBound(curve) / speed;
        if (ratio > 1 + 1e-12) {
          // A leg accelerating from rest to full speed needs up to twice
          // the cruise time to keep the endpoint tangent within the limit.
          duration = attempt ? Math.max(duration, 2 * chord / speed) : duration * ratio;
          continue;
        }
        if (!certifyMovementCurve(curve, nextDomain, field, clearance)) break;
        const restart = tail ? undefined : createMovementCurve(target, start, zero, zero, Math.max(minTravelTime, 2 * chord / speed));
        if (restart && !accepted(restart)) break;
        return { lead, leg: { restart, intent: current, nextIntent: following, curve, elapsed: 0, tail, target, lookahead,
          stop: !tail, fallback }, randomState: sampler.state };
      }
    }
    // If the requested transition cannot fit, try shorter connectors before
    // using the certified departure from rest. Failed attempts consume no seed.
    if (transition) return retries
      ? prepareLeg(nextOrigin, next, nextDomain, clearance, state, startVelocity, undefined, transition / 4, retries - 1)
      : prepareLeg(nextOrigin, next, nextDomain, clearance, state);
    throw new RangeError('Movement precision cannot represent a safe positive leg from this position');
  }
  function install(prepared: ReturnType<typeof prepareLeg>) {
    leg = prepared.leg;
    randomState = prepared.randomState;
    lead = prepared.lead;
    braking = !!lead && !settings.enabled;
    leadTime = 0;
    steer = replan = false;
  }
  install(prepareLeg(position, settings, domain, requiredDistance, randomState, zero, undefined, transitionTime(timing)));

  return {
    get position() { return copy(position); },
    get active() { return settings.enabled || braking; },
    get options() { return structuredClone(settings); },
    get sphere() { return { center: add(position, localCenter), radius, clearance: 0.2 * radius }; },
    get plan() { return structuredClone(leg); },
    update(deltaSeconds) {
      if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new RangeError('Movement deltaSeconds must be finite and nonnegative');
      if (!deltaSeconds || (!settings.enabled && !braking)) return;
      let remaining = Math.min(deltaSeconds, 0.25);
      while (remaining > 0) {
        // Coalesce pointer events until the current turn or pause is over.
        if (steer && !lead && !waiting) {
          steer = false;
          if (weight(settings.influence, add(position, localCenter))) {
            install(prepareLeg(position, settings, domain, requiredDistance, randomState,
              movementCurveVelocity(leg.curve, leg.elapsed), undefined, 0.15));
          }
        }
        if (lead) {
          const step = Math.min(remaining, lead.duration - leadTime);
          leadTime += step;
          remaining -= step;
          position = subtract(evaluateCurve(lead, leadTime), localCenter);
          if (leadTime < lead.duration) return;
          lead = undefined;
          braking = false;
          if (!settings.enabled) return;
          continue;
        }
        if (waiting > 0) {
          const pause = Math.min(waiting, remaining);
          waiting -= pause;
          remaining -= pause;
          continue;
        }
        const current = leg;
        const step = Math.min(remaining, current.curve.duration - current.elapsed);
        current.elapsed += step; remaining -= step;
        position = subtract(evaluateCurve(current.curve, current.elapsed), localCenter);
        if (current.elapsed >= current.curve.duration) {
          position = subtract(current.target, localCenter);
          const velocity = movementCurveVelocity(current.curve, current.curve.duration);
          if (!current.fallback) waiting = current.intent.pause;
          try { install(prepareLeg(position, settings, domain, requiredDistance, randomState, velocity, current.fallback ? undefined : current)); }
          catch (error) {
            const curve = current.tail ?? current.restart;
            if (!curve) throw error;
            const target = curve.controlPoints[5];
            const restart = createMovementCurve(target, curve.controlPoints[0], zero, zero, Math.max(minTravelTime, curve.duration));
            leg = { ...current, curve, elapsed: 0, tail: undefined, target, restart, stop: true, fallback: true };
          }
        }
      }
    },
    setInfluencePoint(point) {
      assertPosition(point, 'influence.point');
      const influence = settings.influence;
      if (influence && !same(influence.point, point)) {
        influence.point = copy(point);
        steer = true;
      }
    },
    setPosition(nextOrigin) {
      const prepared = prepareLeg(nextOrigin, settings, domain, requiredDistance, randomState);
      waiting = 0;
      position = copy(nextOrigin);
      install(prepared);
    },
    setOptions(input, timing) {
      const seconds = transitionTime(timing);
      const next = typeof input === 'boolean' ? { ...settings, enabled: input } : resolve(input, settings);
      if (typeof input === 'boolean' && !seconds) { settings = next; braking = false; return; }
      const nextGeometry = geometry(next);
      const bounds = nextGeometry.domain;
      if (next.seed === settings.seed && same(next.bounds, settings.bounds)) {
        const a = settings.influence, b = next.influence;
        const center = add(position, localCenter);
        const changed = !same(a, b) && !!(weight(a, center) || weight(b, center)) ||
          !same(settings.speed, next.speed) || !same(settings.distance, next.distance) ||
          !same(settings.turnAngle, next.turnAngle) || !same(settings.stop, next.stop);
        if (seconds === undefined || (!changed && next.enabled === settings.enabled)) {
          replan ||= changed;
          settings = next;
          return;
        }
      }
      const velocity = seconds && (braking || settings.enabled) && !waiting
        ? movementCurveVelocity(lead ?? leg.curve, lead ? leadTime : leg.elapsed) : zero;
      const prepared = prepareLeg(position, next, bounds, nextGeometry.requiredDistance,
        next.seed !== settings.seed ? next.seed : randomState, velocity, undefined, seconds);
      settings = next; domain = bounds; requiredDistance = nextGeometry.requiredDistance;
      waiting = 0;
      install(prepared);
    },
    setObstacles(next, commit = true) {
      validate(position, domain, next, requiredDistance);
      // Recertification preserves phase, target identity, velocity and random state.
      const remaining = remainingMovementCurve(leg.curve, leg.elapsed);
      if ([lead && remainingMovementCurve(lead, leadTime), remaining, leg.tail, leg.restart].some(curve => curve && !certifyMovementCurve(curve, domain, next, requiredDistance))) {
        throw new RangeError('Movement precision cannot certify the current path and braking reserve after obstacle changes');
      }
      if (commit) field = next;
    },
  };
}

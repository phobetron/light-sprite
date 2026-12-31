import { assertBounds } from './bounds';
import { assertFloat32, assertPosition, assertVec3, float32, dot, magnitude, subtract } from './math';
import type { TriangleMesh } from './triangleMesh';
import type { Bounds3, Vec3 } from './types';

export type MovementBounds =
  | { shape: 'cube'; center: Vec3; size: Vec3 }
  | { shape: 'sphere'; center: Vec3; radius: number };
export interface MovementDomain {
  shape: 'cube' | 'sphere';
  center: Vec3;
  min: Vec3;
  max: Vec3;
  radius?: number;
}

function validateBounds(bounds: Bounds3): void {
  assertBounds(bounds);
  assertFloat32(bounds.min, 'bounds.min');
  assertFloat32(bounds.max, 'bounds.max');
}
function validateRay(origin: Vec3, direction: Vec3): void {
  assertVec3(origin, 'origin'); assertVec3(direction, 'direction');
  if (Math.abs(Math.hypot(...direction) - 1) > 1e-6) throw new RangeError('Ray direction must be a unit vector');
}

export function normalizeMovementBounds(input: MovementBounds): MovementBounds {
  if (!input || (input.shape !== 'cube' && input.shape !== 'sphere')) throw new RangeError('Movement bounds require cube or sphere shape');
  assertPosition(input.center, 'center');
  const center: Vec3 = [...input.center];
  if (input.shape === 'cube') assertVec3(input.size, 'size');
  center.forEach((value, i) => {
    const extent = input.shape === 'cube' ? float32(input.size[i], 'size', true) / 2 : float32(input.radius, 'radius', true);
    float32(Math.abs(value) + extent, 'bounds extent', false);
  });
  return input.shape === 'cube' ? { shape: 'cube', center, size: [...input.size] } : { shape: 'sphere', center, radius: input.radius };
}

function extents(bounds: MovementBounds): number[] {
  return bounds.shape === 'cube' ? bounds.size.map(value => value / 2) : [bounds.radius, bounds.radius, bounds.radius];
}

export function movementPadding(bounds: MovementBounds, markerRadius: number): number {
  float32(markerRadius, 'markerRadius', false);
  const normalized = normalizeMovementBounds(bounds);
  const half = extents(normalized);
  const scale = Math.max(markerRadius, ...normalized.center.map((value, i) => Math.abs(value) + half[i]));
  return Math.max(1e-6, scale * 2 ** -20);
}

export function prepareDomain(bounds: MovementBounds, markerRadius: number, padding: number): MovementDomain {
  const normalized = normalizeMovementBounds(bounds);
  float32(markerRadius, 'markerRadius', false); float32(padding, 'padding', false);
  const inset = markerRadius + padding;
  const radius = normalized.shape === 'sphere' ? normalized.radius - inset : undefined;
  const half = extents(normalized).map(value => value - inset);
  const min = normalized.center.map((value, i) => value - half[i]) as unknown as Vec3;
  const max = normalized.center.map((value, i) => value + half[i]) as unknown as Vec3;
  if (half.some(value => value <= 0) || min.some((value, i) => value >= max[i])) throw new RangeError('Movement bounds have no positive interior room for the marker');
  return { shape: normalized.shape, center: normalized.center, min, max, ...(radius === undefined ? {} : { radius }) };
}

export function distanceToBounds(point: Vec3, bounds: Bounds3): number {
  assertVec3(point, 'point'); validateBounds(bounds);
  return Math.hypot(...point.map((value, i) => Math.max(bounds.min[i] - value, 0, value - bounds.max[i])));
}

export function clearsObstacle(point: Vec3, obstacle: TriangleMesh, clearance: number): boolean {
  if (distanceToBounds(point, obstacle) > clearance) return true;
  return obstacle.firstContact(point, [0, 0, 0], 0, clearance) === Infinity && !obstacle.contains(point);
}

export function pointInDomain(domain: MovementDomain, point: Vec3): boolean {
  assertVec3(point, 'point');
  if (domain.shape === 'sphere') return magnitude(subtract(point, domain.center)) < domain.radius!;
  return point.every((value, i) => value > domain.min[i] && value < domain.max[i]);
}

export function rayDomainDistance(domain: MovementDomain, origin: Vec3, direction: Vec3): number {
  validateRay(origin, direction);
  if (!pointInDomain(domain, origin)) throw new RangeError('Ray origin must be strictly inside the movement domain');
  if (domain.shape === 'cube') {
    let exit = Infinity;
    for (let i = 0; i < 3; i++) {
      if (direction[i] !== 0) exit = Math.min(exit, ((direction[i] > 0 ? domain.max[i] : domain.min[i]) - origin[i]) / direction[i]);
    }
    return exit;
  }
  const relative = subtract(origin, domain.center);
  const a = dot(direction, direction);
  const b = dot(relative, direction);
  const distance = magnitude(relative);
  const c = (distance - domain.radius!) * (distance + domain.radius!);
  const root = Math.sqrt(b * b - a * c);
  return b > 0 ? -c / (b + root) : (-b + root) / a;
}

/** Earliest contact up to maxDistance. Tangency is conservatively a contact. */
export function firstObstacleDistance(origin: Vec3, direction: Vec3, maxDistance: number, bounds: TriangleMesh, requiredDistance: number): number {
  validateRay(origin, direction); validateBounds(bounds);
  float32(maxDistance, 'maxDistance', false); float32(requiredDistance, 'requiredDistance', false);
  return Math.min(maxDistance, bounds.firstContact(origin, direction, maxDistance, requiredDistance));
}

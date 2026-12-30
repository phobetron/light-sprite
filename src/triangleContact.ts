import type { Vec3 } from './types';

const roundoff = 8 * Number.EPSILON;
const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const divide = (v: Vec3, divisor: number): Vec3 => [v[0] / divisor, v[1] / divisor, v[2] / divisor];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const crossMagnitude = (a: Vec3, b: Vec3): Vec3 => [
  Math.abs(a[1] * b[2]) + Math.abs(a[2] * b[1]),
  Math.abs(a[2] * b[0]) + Math.abs(a[0] * b[2]),
  Math.abs(a[0] * b[1]) + Math.abs(a[1] * b[0]),
];
const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
const dotMagnitude = (a: Vec3, b: Vec3): number =>
  Math.abs(a[0] * b[0]) + Math.abs(a[1] * b[1]) + Math.abs(a[2] * b[2]);

function onSegment(distance: number, limit: number): number {
  return distance >= 0 && Number.isFinite(distance) && distance - limit <= roundoff * distance
    ? Math.min(distance, limit) : Infinity;
}

// Solve the ray against a sphere in vertex-relative space, or a circle in the
// plane perpendicular to an edge. Measuring the miss distance with a cross
// product avoids subtracting two squared distances for long, grazing sweeps.
function roundContact(offset: Vec3, velocity: Vec3, radius: number, limit: number, offsetMagnitude?: Vec3): number {
  const start = length(offset);
  const startError = offsetMagnitude ? length(offsetMagnitude) : start;
  if (start - radius <= roundoff * (startError + radius)) return 0;
  if (limit === 0) return Infinity;
  const speed = length(velocity);
  if (speed === 0) return Infinity;
  const unit = divide(velocity, speed);
  const approach = -dot(offset, unit);
  if (approach <= 0) return Infinity;
  const miss = length(cross(offset, unit));
  const crossError = length(crossMagnitude(offset, unit));
  const offsetError = offsetMagnitude ? length(crossMagnitude(offsetMagnitude, unit)) : 0;
  if (miss - radius > roundoff * (crossError + offsetError + radius)) return Infinity;
  const halfChord = Math.sqrt(Math.max(0, radius - miss) * (radius + miss));
  // Rationalize the entry distance when it is close to the ray origin.
  const entry = approach < 2 * halfChord
    ? (start - radius) * ((start + radius) / (approach + halfChord))
    : approach - halfChord;
  return onSegment(entry / speed, limit);
}

function faceContains(
  normal: Vec3, edges: readonly Vec3[], offsets: readonly Vec3[], direction: Vec3, distance: number,
): boolean {
  return edges.every((edge, i) => {
    const inward = cross(normal, edge);
    const start = dot(inward, offsets[i]);
    const step = dot(inward, direction) * distance;
    const error = roundoff * (dotMagnitude(inward, offsets[i]) + dotMagnitude(inward, direction) * distance);
    return start + step >= -error;
  });
}

/** Earliest contact along a unit-direction sweep, including stationary overlap. */
export function firstTriangleContact(
  origin: Vec3, direction: Vec3, maxDistance: number, radius: number, a: Vec3, b: Vec3, c: Vec3,
): number {
  const edges = [subtract(b, a), subtract(c, b), subtract(a, c)];
  const offsets = [subtract(origin, a), subtract(origin, b), subtract(origin, c)];
  const normalVector = cross(edges[0], subtract(c, a));
  const normalLength = length(normalVector);
  let nearest = Infinity;
  if (normalLength > 0) {
    const normal = divide(normalVector, normalLength);
    const height = dot(normal, offsets[0]);
    const heightError = roundoff * (dotMagnitude(normal, offsets[0]) + radius);
    const speed = dot(normal, direction);
    if (Math.abs(height) - radius <= heightError) {
      if (faceContains(normal, edges, offsets, direction, 0)) return 0;
    } else if (speed !== 0 && maxDistance > 0) {
      const face = onSegment((Math.sign(height) * radius - height) / speed, maxDistance);
      if (face < Infinity && faceContains(normal, edges, offsets, direction, face)) nearest = face;
    }
  }

  // The face slab and three edge capsules together give every point within
  // radius of the triangle. A degenerate face still has its edges and vertices.
  for (let i = 0; i < edges.length && nearest > 0; i++) {
    const limit = Math.min(nearest, maxDistance);
    const offset = offsets[i];
    nearest = Math.min(nearest, roundContact(offset, direction, radius, limit));
    const edgeLength = length(edges[i]);
    if (edgeLength === 0 || nearest === 0) continue;
    const axis = divide(edges[i], edgeLength);
    const side = roundContact(
      cross(offset, axis), cross(direction, axis), radius, limit, crossMagnitude(offset, axis),
    );
    if (side >= nearest) continue;
    const alongStart = dot(offset, axis);
    const alongStep = dot(direction, axis) * side;
    const along = alongStart + alongStep;
    const error = roundoff * (dotMagnitude(offset, axis) + dotMagnitude(direction, axis) * side + edgeLength);
    if (along >= -error && along - edgeLength <= error) nearest = side;
  }
  return nearest;
}

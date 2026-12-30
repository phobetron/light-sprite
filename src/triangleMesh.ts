import { firstTriangleContact } from './triangleContact';
import type { Bounds3, Mat4, MutableVec3, PositionSource, Vec3 } from './types';

export interface TriangleMesh extends Bounds3 {
  firstContact(origin: Vec3, direction: Vec3, maxDistance: number, radius: number): number;
  contains(point: Vec3): boolean;
}

interface Leaf extends Bounds3 {
  start: number;
  end: number;
}

interface Branch extends Bounds3 {
  left: Node;
  right: Node;
}

type Node = Leaf | Branch;
const leafSize = 8;

function worldTriangles(source: PositionSource, matrix: Mat4): Float64Array {
  const { positions, indices, stride = 3, offset = 0, start = 0 } = source;
  const vertices = Math.max(0, Math.floor((positions.length - offset - 3) / stride) + 1);
  const available = indices?.length ?? vertices;
  const count = source.count ?? available - start;
  if (!Number.isSafeInteger(count) || count <= 0 || count % 3 !== 0 || count > available - start) {
    throw new RangeError('Triangle draw range must contain complete triangles');
  }

  const triangles = new Float64Array(count * 3);
  for (let item = 0; item < count; item++) {
    const vertex = indices ? indices[start + item] : start + item;
    if (!Number.isSafeInteger(vertex) || vertex < 0 || vertex >= vertices) {
      throw new RangeError('Index exceeds available vertices');
    }

    const position = offset + vertex * stride;
    const x = positions[position], y = positions[position + 1], z = positions[position + 2];
    for (let axis = 0; axis < 3; axis++) {
      const coordinate = matrix[axis] * x + matrix[axis + 4] * y + matrix[axis + 8] * z + matrix[axis + 12];
      if (!Number.isFinite(Math.fround(coordinate))) throw new RangeError('World positions must fit finite float32 values.');
      triangles[item * 3 + axis] = coordinate;
    }
  }
  return triangles;
}

function buildTree(triangles: Float64Array, order: Uint32Array): Node {
  const triangleBounds = new Float64Array(order.length * 6);
  for (let triangle = 0; triangle < order.length; triangle++) {
    order[triangle] = triangle;
    for (let axis = 0; axis < 3; axis++) {
      const vertex = triangle * 9 + axis;
      const a = triangles[vertex], b = triangles[vertex + 3], c = triangles[vertex + 6];
      triangleBounds[triangle * 6 + axis] = Math.min(a, b, c);
      triangleBounds[triangle * 6 + axis + 3] = Math.max(a, b, c);
    }
  }

  function center(bound: number, axis: number): number {
    return triangleBounds[bound + axis] / 2 + triangleBounds[bound + axis + 3] / 2;
  }

  function build(start: number, end: number): Node {
    const min: MutableVec3 = [Infinity, Infinity, Infinity];
    const max: MutableVec3 = [-Infinity, -Infinity, -Infinity];
    const centerMin: MutableVec3 = [Infinity, Infinity, Infinity];
    const centerMax: MutableVec3 = [-Infinity, -Infinity, -Infinity];
    for (let item = start; item < end; item++) {
      const bound = order[item] * 6;
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis], triangleBounds[bound + axis]);
        max[axis] = Math.max(max[axis], triangleBounds[bound + axis + 3]);
        const centroid = center(bound, axis);
        centerMin[axis] = Math.min(centerMin[axis], centroid);
        centerMax[axis] = Math.max(centerMax[axis], centroid);
      }
    }

    const size = end - start;
    if (size <= leafSize) return { min, max, start, end };

    let axis = 0;
    for (let candidate = 1; candidate < 3; candidate++) {
      if (centerMax[candidate] - centerMin[candidate] > centerMax[axis] - centerMin[axis]) axis = candidate;
    }
    const midpoint = centerMin[axis] / 2 + centerMax[axis] / 2;
    let split = start;
    for (let item = start; item < end; item++) {
      const triangle = order[item];
      if (center(triangle * 6, axis) < midpoint) {
        order[item] = order[split];
        order[split++] = triangle;
      }
    }

    // Keep tree depth bounded for coincident centers and highly uneven distributions.
    if (Math.min(split - start, end - split) < size / 8) split = start + Math.floor(size / 2);
    return { min, max, left: build(start, split), right: build(split, end) };
  }

  return build(0, order.length);
}

function entryDistance(bounds: Bounds3, origin: Vec3, direction: Vec3, distance: number, radius: number): number {
  let enter = 0, exit = distance;
  for (let axis = 0; axis < 3; axis++) {
    const start = origin[axis], component = direction[axis];
    // Round the broad phase outward so an exact tangency can reach the narrow phase.
    const scale = Math.max(Math.abs(start), Math.abs(bounds.min[axis]), Math.abs(bounds.max[axis]), radius);
    const expansion = radius + scale * (8 * Number.EPSILON);
    const min = bounds.min[axis] - expansion;
    const max = bounds.max[axis] + expansion;
    if (component === 0) {
      if (start < min || start > max) return Infinity;
      continue;
    }
    const near = (min - start) / component, far = (max - start) / component;
    enter = Math.max(enter, Math.min(near, far));
    exit = Math.min(exit, Math.max(near, far));
    if (enter > exit) return Infinity;
  }
  return enter;
}

// A sheet has no solid interior. Weld equal positions (including unindexed
// faces and normal seams) and check edge parity only for possible inside hits.
function isClosed(triangles: Float64Array): boolean {
  const vertices = new Map<string, number>();
  const edges = new Set<number>();
  function vertex(i: number) {
    const key = `${triangles[i]},${triangles[i + 1]},${triangles[i + 2]}`;
    let id = vertices.get(key);
    if (id === undefined) vertices.set(key, id = vertices.size);
    return id;
  }
  function edge(a: number, b: number) {
    if (a === b) return;
    const key = Math.min(a, b) * (triangles.length / 3) + Math.max(a, b);
    if (!edges.delete(key)) edges.add(key);
  }
  for (let i = 0; i < triangles.length; i += 9) {
    const a = vertex(i), b = vertex(i + 3), c = vertex(i + 6);
    edge(a, b); edge(b, c); edge(c, a);
  }
  return edges.size === 0;
}

export function createTriangleMesh(source: PositionSource, matrix: Mat4): TriangleMesh {
  const triangles = worldTriangles(source, matrix);
  const order = new Uint32Array(triangles.length / 9);
  const root = buildTree(triangles, order);
  let closed: boolean | undefined;
  return {
    min: root.min, max: root.max,
    contains([x, y, z]) {
      if (closed === false) return false;
      // Intersect a line along X. Half-open projected edges count a shared
      // diagonal once. Surface contact itself is handled by the sphere sweep.
      let left = 0, right = 0;
      function visit(node: Node): void {
        if (y < node.min[1] || y > node.max[1] || z < node.min[2] || z > node.max[2]) return;
        if ('left' in node) {
          visit(node.left); visit(node.right);
          return;
        }
        for (let item = node.start; item < node.end; item++) {
          const i = order[item] * 9;
          let inside = false;
          for (let j = 0; j < 9; j += 3) {
            const a = i + j, b = i + (j + 3) % 9;
            const low = triangles[a + 2] < triangles[b + 2] ? a : b;
            const high = low === a ? b : a;
            if (z < triangles[low + 2] || z >= triangles[high + 2]) continue;
            const t = (z - triangles[low + 2]) / (triangles[high + 2] - triangles[low + 2]);
            if (y < triangles[low + 1] + t * (triangles[high + 1] - triangles[low + 1])) inside = !inside;
          }
          if (!inside) continue;
          const ay = triangles[i + 1] - y, az = triangles[i + 2] - z;
          const by = triangles[i + 4] - y, bz = triangles[i + 5] - z;
          const cy = triangles[i + 7] - y, cz = triangles[i + 8] - z;
          const a = by * cz - bz * cy, b = cy * az - cz * ay, c = ay * bz - az * by;
          const hit = (a * triangles[i] + b * triangles[i + 3] + c * triangles[i + 6]) / (a + b + c);
          if (hit < x) left++; else right++;
        }
      }
      visit(root);
      if (!(left % 2 && right % 2)) return false;
      return closed ??= isClosed(triangles);
    },
    firstContact(origin, direction, maxDistance, radius) {
      const rootEntry = entryDistance(root, origin, direction, maxDistance, radius);
      if (rootEntry === Infinity) return Infinity;

      let first = Infinity;
      const a: MutableVec3 = [0, 0, 0], b: MutableVec3 = [0, 0, 0], c: MutableVec3 = [0, 0, 0];
      function visit(node: Node, entry: number): void {
        if (entry === Infinity || entry > first || first === 0) return;
        if ('start' in node) {
          for (let item = node.start; item < node.end; item++) {
            const triangle = order[item] * 9;
            for (let axis = 0; axis < 3; axis++) {
              a[axis] = triangles[triangle + axis];
              b[axis] = triangles[triangle + axis + 3];
              c[axis] = triangles[triangle + axis + 6];
            }
            const distance = firstTriangleContact(origin, direction, Math.min(first, maxDistance), radius, a, b, c);
            first = Math.min(first, distance);
            if (first === 0) return;
          }
          return;
        }

        const limit = Math.min(first, maxDistance);
        const leftEntry = entryDistance(node.left, origin, direction, limit, radius);
        const rightEntry = entryDistance(node.right, origin, direction, limit, radius);
        if (leftEntry <= rightEntry) {
          visit(node.left, leftEntry);
          visit(node.right, rightEntry);
        } else {
          visit(node.right, rightEntry);
          visit(node.left, leftEntry);
        }
      }

      visit(root, rootEntry);
      return first;
    },
  };
}

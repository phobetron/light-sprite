import { computeBounds } from './bounds';
import type { PositionSource } from './types';

/** Keep only the selected triangles, detached from subsequent host mutations. */
export function snapshotTriangles<T extends Float32Array | Float64Array>(
  source: PositionSource,
  ArrayType: { new(length: number): T; BYTES_PER_ELEMENT: number },
) {
  const bounds = computeBounds(source);
  const { positions, stride = 3, offset = 0, start = 0, indices } = source;
  const available = indices?.length ?? Math.max(0, Math.floor((positions.length - offset - 3) / stride) + 1);
  const count = source.count ?? available - start;
  if (count % 3 !== 0) throw new RangeError('Models require complete triangles (a draw count divisible by three).');
  // Remap only referenced vertices: draw ranges may select a small part of a
  // large/interleaved source. Keep triangle order and use indices only if cheaper.
  let remap: Map<number, number> | undefined;
  if (indices) {
    remap = new Map();
    for (let item = 0; item < count; item++) {
      const vertex = indices[start + item];
      if (!remap.has(vertex)) remap.set(vertex, remap.size);
    }
  }
  // WebGL 2 reserves the maximum element value for fixed primitive restart.
  const indexBytes = remap && remap.size <= 65535 ? 2 : 4;
  const vertexBytes = 3 * ArrayType.BYTES_PER_ELEMENT;
  const indexed = remap && remap.size * vertexBytes + count * indexBytes < count * vertexBytes;
  const packed = new ArrayType((indexed ? remap!.size : count) * 3);
  const packedIndices = indexed ? (indexBytes === 2 ? new Uint16Array(count) : new Uint32Array(count)) : undefined;
  if (indexed) {
    for (const [vertex, destination] of remap!) {
      for (let axis = 0; axis < 3; axis++) packed[destination * 3 + axis] = positions[offset + vertex * stride + axis];
    }
    for (let item = 0; item < count; item++) packedIndices![item] = remap!.get(indices![start + item])!;
  } else {
    for (let item = 0; item < count; item++) {
      const vertex = indices ? indices[start + item] : start + item;
      for (let axis = 0; axis < 3; axis++) packed[item * 3 + axis] = positions[offset + vertex * stride + axis];
    }
  }
  if (!packed.every(Number.isFinite)) throw new RangeError('Shadow positions must be representable as finite float32 values.');
  return { positions: packed, indices: packedIndices, bounds };
}

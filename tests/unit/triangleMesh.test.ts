import { describe, expect, it } from '@rstest/core';
import { identityMatrix } from '../../src/math';
import { createBoxGeometry } from '../../src/geometry';
import { firstTriangleContact } from '../../src/triangleContact';
import { createTriangleMesh } from '../../src/triangleMesh';
import type { Vec3 } from '../../src/types';

describe('triangle mesh collision', () => {
  it('distinguishes a sealed solid from two unconnected sheets around empty space', () => {
    const box = createBoxGeometry({ width: 2, height: 2, depth: 2 });
    const solid = createTriangleMesh(box, identityMatrix());
    const sheets = createTriangleMesh({ ...box, count: 12 }, identityMatrix());
    for (const point of [[0, 0, 0], [0, -0.5, 0.3], [0.8, 0.25, 0.25]] as const) {
      expect(solid.contains(point)).toBe(true);
      expect(sheets.contains(point)).toBe(false);
    }
    expect(solid.contains([1.5, 0, 0])).toBe(false);
  });

  it('uses the selected interleaved index range and exact world-space clearance', () => {
    const positions = [NaN, -2, -2, 0, NaN, 2, -2, 0, NaN, 0, 2, 0];
    const indices = [99, 2, 1, 0, 99];
    const transform = [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, -4, 0, 10, -5, 7, 1];
    const mesh = createTriangleMesh({ positions, indices, stride: 4, offset: 1, start: 1, count: 3 }, transform);
    positions.fill(NaN);
    indices.fill(99);
    transform[14] = -7;

    expect(mesh.firstContact([10, -5, 10], [0, 0, -1], 2.5, 0.5)).toBeCloseTo(2.5, 10);
    expect(mesh.firstContact([10, -5, 4], [0, 0, 1], 4, 0.5)).toBeCloseTo(2.5, 10);
    expect(mesh.firstContact([10, -5, 10], [0, 0, -1], 2.49, 0.5)).toBe(Infinity);
    expect(mesh.firstContact([10, -5, 7.25], [0, 0, 0], 0, 0.5)).toBe(0);
    expect(mesh.firstContact([10, -5, 7.75], [0, 0, 0], 0, 0.5)).toBe(Infinity);
  });

  it('permits a pass through empty space within the triangle bounds', () => {
    const positions = [90, 90, 90, 0, 0, 0, 4, 0, 0, 0, 4, 0];
    const mesh = createTriangleMesh({ positions, start: 1 }, identityMatrix());
    expect(mesh.firstContact([3, 3, 2], [0, 0, -1], 4, 0.5)).toBe(Infinity);
    expect(mesh.firstContact([1, 1, 2], [0, 0, -1], 4, 0.5)).toBeCloseTo(1.5, 10);
  });

  it('preserves point contacts when coincident centers require a balanced split', () => {
    const triangle = [1, 2, 3, 1, 2, 3, 1, 2, 3];
    const positions = Array.from({ length: 64 }, () => triangle).flat();
    const mesh = createTriangleMesh({ positions }, identityMatrix());
    expect(mesh.firstContact([1, 2, 0], [0, 0, 1], 4, 0.5)).toBeCloseTo(2.5, 10);
    expect(mesh.firstContact([1.5, 2, 0], [0, 0, 1], 4, 0.5)).toBeCloseTo(3, 10);
  });

  it('finds the same closest contact as a linear scan through a spatially distributed mesh', () => {
    const triangles: [Vec3, Vec3, Vec3][] = [];
    for (let x = -6; x <= 6; x++) {
      for (let y = -6; y <= 6; y++) {
        for (const z of [-3, 2]) {
          triangles.push([[3 * x, 3 * y, z], [3 * x + 2, 3 * y, z], [3 * x, 3 * y + 2, z]]);
        }
      }
    }

    const positions = triangles.flat(2);
    const mesh = createTriangleMesh({ positions }, identityMatrix());
    const sweeps: [Vec3, Vec3, number, number][] = [
      [[-9.5, 3.25, 4], [0, 0, -1], 15, 0.5],
      [[-8.5, 3.25, 4], [0, 0, -1], 15, 0.5],
      [[-8.5, 3.25, -5], [0, 0, 1], 15, 0.5],
      [[0.5, 0.5, 4], [0, 0, -1], 1, 1],
      [[9.5, 6.5, 0], [0, 0, 0], 0, 0.5],
      [[-9, 6, 5], [0.6, 0, -0.8], 15, 0.2],
      [[20.5, 6, 2], [-1, 0, 0], 44, 0.2],
    ];
    for (const sweep of sweeps) {
      const expected = Math.min(...triangles.map(triangle => firstTriangleContact(...sweep, ...triangle)));
      const result = mesh.firstContact(...sweep);
      if (Number.isFinite(expected)) expect(result).toBeCloseTo(expected, 10);
      else expect(result).toBe(Infinity);
    }
  });

  it('rejects incomplete triangles rather than dropping the partial draw range', () => {
    const positions = [0, 0, 0, 4, 0, 0, 0, 4, 0, 1, 1, 0];
    expect(() => createTriangleMesh({ positions }, identityMatrix())).toThrow(/complete triangles/);
    expect(() => createTriangleMesh({ positions, indices: [1, 2, 3, 0], count: 2 }, identityMatrix())).toThrow(/complete triangles/);
    expect(() => createTriangleMesh({ positions, indices: [1, 2, 4] }, identityMatrix())).toThrow(/available vertices/);
  });
});

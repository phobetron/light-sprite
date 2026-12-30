import { describe, expect, it } from '@rstest/core';
import { firstTriangleContact } from '../../src/triangleContact';
import type { Vec3 } from '../../src/types';

const a: Vec3 = [0, 0, 0], b: Vec3 = [4, 0, 0], c: Vec3 = [0, 4, 0];

describe('swept sphere triangle contact', () => {
  it('finds the face from either side or winding and respects the distance limit', () => {
    expect(firstTriangleContact([1, 1, 3], [0, 0, -1], 6, 0.5, a, b, c)).toBe(2.5);
    expect(firstTriangleContact([1, 1, -3], [0, 0, 1], 2.5, 0.5, a, c, b)).toBe(2.5);
    expect(firstTriangleContact([1, 1, -3], [0, 0, 1], 2.49, 0.5, a, b, c)).toBe(Infinity);
    expect(firstTriangleContact([1, 1, 3], [0, 0, 1], 6, 0.5, a, b, c)).toBe(Infinity);
    expect(firstTriangleContact([3, 3, 3], [0, 0, -1], 6, 0.5, a, b, c)).toBe(Infinity);
  });

  it('finds edge and vertex contact at the rounded boundary', () => {
    expect(firstTriangleContact([2, -3, 0.6], [0, 1, 0], 5, 1, a, b, c)).toBeCloseTo(2.2, 12);
    expect(firstTriangleContact([-3, -0.6, 0.6], [1, 0, 0], 5, 1, a, b, c))
      .toBeCloseTo(3 - Math.sqrt(0.28), 12);
    expect(firstTriangleContact([-3, -0.8, 0.8], [1, 0, 0], 5, 1, a, b, c)).toBe(Infinity);
  });

  it('reports exact tangency on parallel sweeps and allows nearby misses', () => {
    expect(firstTriangleContact([2, -3, 1], [0, 1, 0], 5, 1, a, b, c)).toBe(3);
    expect(firstTriangleContact([2, -3, 1 + 1e-8], [0, 1, 0], 5, 1, a, b, c)).toBe(Infinity);
    expect(firstTriangleContact([-3, -1, 0], [1, 0, 0], 5, 1, a, b, c)).toBe(3);
  });

  it('reports initial overlap and stationary contact at all triangle features', () => {
    const stationary: Vec3 = [0, 0, 0];
    expect(firstTriangleContact([1, 1, -0.25], [0, 0, -1], 5, 0.5, a, b, c)).toBe(0);
    expect(firstTriangleContact([1, 1, 0.5], stationary, 0, 0.5, a, b, c)).toBe(0);
    expect(firstTriangleContact([2, -0.5, 0], stationary, 0, 0.5, a, b, c)).toBe(0);
    expect(firstTriangleContact([-0.25, -0.25, 0], stationary, 0, 0.5, a, b, c)).toBe(0);
    expect(firstTriangleContact([2, -0.51, 0], stationary, 0, 0.5, a, b, c)).toBe(Infinity);
  });

  it('retains the segments and endpoints of zero-area triangles', () => {
    expect(firstTriangleContact([3, -2, 0], [0, 1, 0], 5, 0.5, a, b, [2, 0, 0])).toBe(1.5);
    expect(firstTriangleContact([3, -2, 0], [0, 1, 0], 5, 0.5, a, b, b)).toBe(1.5);
    expect(firstTriangleContact([-2, 0, 0], [1, 0, 0], 5, 0.5, a, a, a)).toBe(1.5);
    expect(firstTriangleContact([5, -2, 0], [0, 1, 0], 5, 0.5, a, b, b)).toBe(Infinity);
  });

  it('retains thin faces and zero-radius intersections', () => {
    const thin: Vec3 = [0, 1e-15, 0];
    expect(firstTriangleContact([1, 2.5e-16, 5], [0, 0, -1], 10, 0, a, b, thin)).toBe(5);
    expect(firstTriangleContact([1, -2.5e-16, 5], [0, 0, -1], 10, 0, a, b, thin)).toBe(Infinity);
  });

  it('preserves the radius term for distant grazing contact', () => {
    const hit = firstTriangleContact([-1e9, -0.8, 0], [1, 0, 0], 2e9, 1, a, a, a);
    expect(hit).toBe(1e9 - 0.6);
    expect(firstTriangleContact([-1e9, -1.00001, 0], [1, 0, 0], 2e9, 1, a, a, a)).toBe(Infinity);
  });
});

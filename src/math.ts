import type { Mat4, Vec3 } from './types';

/** A constant or a fresh uniform sample between the two bounds. */
export type Range = number | readonly [min: number, max: number];

/** Duration in seconds for a live change. Omit to keep the current phase. */
export interface TransitionOptions { transition: number }

export function transitionTime(options?: TransitionOptions): number | undefined {
  return options === undefined ? undefined : duration(options?.transition, 'transition');
}

/** Compare resolved settings, whose keys are fixed by their respective resolvers. */
export function same<T>(a: T, b: T): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  for (const key in a) if (!same(a[key], b[key])) return false;
  return true;
}

export function range(value: Range, name: string, validate = duration): Range {
  if (typeof value === 'number') return validate(value, name);
  if (!Array.isArray(value) || value.length !== 2 || !(value[0] < value[1])) {
    throw new RangeError(`${name} must be a number or an increasing pair`);
  }
  return Object.freeze([validate(value[0], name), validate(value[1], name)] as const);
}

function duration(value: number, name: string): number {
  return float32(value, name, value !== 0);
}

/** Mulberry32 output for the caller's current state. */
function randomValue(value: number): number {
  value = Math.imul(value ^ value >>> 15, value | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 4294967296;
}
export class Sampler {
  constructor(public state: number) {}

  random(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    return randomValue(this.state);
  }

  sample(value: Range, count = false): number {
    if (typeof value === 'number') return value;
    const [min, max] = value;
    return count ? min + Math.floor(this.random() * (max - min + 1)) : min + this.random() * (max - min);
  }

  chance(p: number): boolean {
    return p === 1 || (p > 0 && this.random() < p);
  }
}

export const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const magnitude = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
export const normalize = (v: Vec3): Vec3 => {
  const length = magnitude(v);
  if (!Number.isFinite(length) || length === 0) throw new RangeError('Camera direction and up must define a finite basis');
  return [v[0] / length, v[1] / length, v[2] / length];
};
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export function unitInterval(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new RangeError(`${name} must be finite and between zero and one`);
  return value;
}
export function uint32(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError(`${name} must be a uint32`);
  return value;
}
export function float32(value: number, name: string, positive: boolean): number {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || (positive ? value <= 0 || Math.fround(value) <= 0 : value < 0)) {
    throw new RangeError(`${name} must be a finite ${positive ? 'positive ' : 'nonnegative '}float32 number`);
  }
  return value;
}
export function assertVec3(value: Vec3, name: string): void {
  if (!value || value.length !== 3 || !Number.isFinite(value[0]) || !Number.isFinite(value[1]) || !Number.isFinite(value[2])) {
    throw new RangeError(`${name} must contain three finite numbers`);
  }
}
export function assertFloat32(values: ArrayLike<number>, name: string): void {
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(Math.fround(values[i]))) throw new RangeError(`${name} must fit finite float32 values`);
  }
}
export function assertPosition(value: Vec3, name = 'position'): void {
  assertVec3(value, name);
  assertFloat32(value, name);
}
export function assertMatrix(value: Mat4, name = 'matrix'): void {
  if (!value || value.length !== 16) throw new RangeError(`${name} must contain sixteen finite numbers`);
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(value[i])) throw new RangeError(`${name} must contain sixteen finite numbers`);
  }
}
export function assertAffine(matrix: Mat4): void {
  assertMatrix(matrix);
  if (matrix[3] !== 0 || matrix[7] !== 0 || matrix[11] !== 0 || matrix[15] !== 1) throw new RangeError('Expected an affine matrix');
}
export function identityMatrix(): Float32Array {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
export function translationMatrix(position: Vec3): Float32Array {
  assertVec3(position, 'position');
  const result = identityMatrix();
  result.set(position, 12);
  assertMatrix(result);
  return result;
}
export function multiplyMatrices(a: Mat4, b: Mat4): Float32Array {
  assertMatrix(a, 'a');
  assertMatrix(b, 'b');
  const result = new Float32Array(16);
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[column * 4 + k];
      result[column * 4 + row] = sum;
    }
  }
  assertMatrix(result);
  return result;
}
export function perspectiveMatrix(fovY: number, aspect: number, near: number, far: number): Float32Array {
  if (![fovY, aspect, near, far].every(Number.isFinite) || fovY <= 0 || fovY >= Math.PI || aspect <= 0 || near <= 0 || far <= near) {
    throw new RangeError('Perspective requires 0 < fovY < PI, aspect > 0 and 0 < near < far');
  }
  const f = 1 / Math.tan(fovY / 2);
  const result = new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0]);
  assertMatrix(result);
  return result;
}
export function lookAtMatrix(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Float32Array {
  assertVec3(eye, 'eye'); assertVec3(target, 'target'); assertVec3(up, 'up');
  const z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  const x = normalize(cross(normalize(up), z));
  const y = cross(z, x);
  const result = new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
  assertMatrix(result);
  return result;
}

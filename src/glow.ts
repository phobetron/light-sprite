import { assertMatrix } from './math';
import type { Mat4, Vec3 } from './types';

export const GLOW_LAYERS = 16;

/** Direction in which conventional framebuffer depth increases. */
export function glowDepthDirection(viewProjection: Mat4, right: Vec3, up: Vec3): Vec3 {
  const normal: Vec3 = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
  const orientation = viewProjection[2] * normal[0] + viewProjection[6] * normal[1] + viewProjection[10] * normal[2];
  if (!Number.isFinite(orientation) || orientation === 0) throw new RangeError('Glow camera must define a forward depth direction.');
  const sign = Math.sign(orientation);
  return [normal[0] * sign, normal[1] * sign, normal[2] * sign];
}

export const glowVertexSource = `#version 300 es
layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec3 a_position;
layout(location = 2) in vec4 a_light;
layout(location = 3) in vec4 a_glow;
uniform mat4 u_viewProjection;
uniform vec3 u_right;
uniform vec3 u_up;
uniform vec3 u_depthDirection;
out vec2 v_quad;
flat out float v_layer;
flat out vec4 v_light;
flat out vec3 v_glow;
void main() {
  v_light = a_light;
  v_glow = a_glow.yzw;
  v_layer = (float(gl_InstanceID % ${GLOW_LAYERS}) + 0.5) / ${GLOW_LAYERS}.0;
  v_quad = a_corner * sqrt(max(0.0, 1.0 - v_layer * v_layer));
  vec3 world = a_position + a_glow.x * (u_right * v_quad.x + u_up * v_quad.y + u_depthDirection * v_layer);
  gl_Position = u_viewProjection * vec4(world, 1.0);
}
`;

export const glowFragmentSource = `#version 300 es
precision highp float;
in vec2 v_quad;
flat in float v_layer;
flat in vec4 v_light;
flat in vec3 v_glow;
out vec4 outColor;
void main() {
  float r2 = dot(v_quad, v_quad) + v_layer * v_layer;
  if (r2 >= 1.0) discard;
  float nearestLayer = 0.5 / ${GLOW_LAYERS}.0;
  float weight = exp(-v_glow.y * max(0.0, r2 - nearestLayer * nearestLayer)) * (1.0 - smoothstep(0.64, 1.0, r2)) * v_glow.z;
  outColor = vec4(v_light.rgb * v_light.a * v_glow.x * weight, 0.0);
}
`;

/**
 * Recover a world-space billboard basis from a standard symmetric perspective
 * or orthographic projection times a rigid camera view. Rows 0 and 1 encode
 * the scaled camera right/up vectors. Arbitrary projective/sheared cameras
 * need an explicit camera basis and are outside this renderer's contract.
 */
export function glowBillboardBasis(viewProjection: Mat4): { right: Vec3; up: Vec3 } {
  assertMatrix(viewProjection, 'viewProjection');
  const normalize = (value: Vec3): Vec3 => {
    const length = Math.hypot(...value);
    if (!Number.isFinite(length) || length === 0) {
      throw new RangeError('Glow camera must define nonzero independent right and up vectors.');
    }
    return [value[0] / length, value[1] / length, value[2] / length];
  };
  const right = normalize([viewProjection[0], viewProjection[4], viewProjection[8]]);
  const rowUp = normalize([viewProjection[1], viewProjection[5], viewProjection[9]]);
  const dot = right[0] * rowUp[0] + right[1] * rowUp[1] + right[2] * rowUp[2];
  const orthogonal: Vec3 = [rowUp[0] - dot * right[0], rowUp[1] - dot * right[1], rowUp[2] - dot * right[2]];
  if (Math.hypot(...orthogonal) < 1e-7) {
    throw new RangeError('Glow camera must define nonzero independent right and up vectors.');
  }
  return { right, up: normalize(orthogonal) };
}

export function glowNormalization(falloff: number): number {
  let densitySum = 0;
  const nearestLayerSquared = (0.5 / GLOW_LAYERS) ** 2;
  for (let slice = 0; slice < GLOW_LAYERS; slice++) {
    const r2 = ((slice + 0.5) / GLOW_LAYERS) ** 2;
    const edge = Math.max(0, Math.min(1, (r2 - 0.64) / 0.36));
    // Factor out the nearest layer's density for finite results at high falloff.
    densitySum += Math.exp(-falloff * (r2 - nearestLayerSquared)) * (1 - edge * edge * (3 - 2 * edge));
  }
  return 1 / densitySum;
}

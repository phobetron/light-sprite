import type { ResolvedGlow } from './effects';
import { GLOW_LAYERS, glowBillboardBasis, glowDepthDirection, glowFragmentSource, glowVertexSource } from './glow';
import type { Geometry, Mat4, Vec3 } from './types';
import { createProgram } from './webgl';

export interface MarkerInstance {
  readonly position: Vec3;
  readonly color: Vec3;
  readonly brightness: number;
  readonly glow: ResolvedGlow;
  readonly normalization: number;
}

// XYZ and RGBA (brightness in A), plus radius, intensity, falloff and
// normalization for each halo. All its depth slices share one record.
const markerStride = 7;
const glowStride = markerStride + 4;

const vertexSource = `#version 300 es
layout(location = 0) in vec3 a_vertex;
layout(location = 1) in vec3 a_position;
layout(location = 2) in vec4 a_light;
uniform mat4 u_viewProjection;
flat out vec4 v_light;
void main() {
  v_light = a_light;
  gl_Position = u_viewProjection * vec4(a_vertex + a_position, 1.0);
}
`;
const fragmentSource = `#version 300 es
precision highp float;
flat in vec4 v_light;
out vec4 outColor;
void main() { outColor = vec4(v_light.rgb * v_light.a, 1.0); }
`;

function reserve(data: Float32Array<ArrayBuffer>, length: number): Float32Array<ArrayBuffer> {
  if (length <= data.length) return data;
  const next = new Float32Array(Math.max(length, 2 * data.length));
  next.set(data);
  return next;
}

export function createMarkerRenderer(gl: WebGL2RenderingContext, geometry: Geometry, center: Vec3) {
  function createPass(
    vertex: string, fragment: string, vertices: Float32Array, vertexSize: number,
    stride: number, divisor: number, indices?: Uint16Array | Uint32Array,
  ) {
    const program = createProgram(gl, vertex, fragment);
    let vao: WebGLVertexArrayObject | null = null;
    const buffers: WebGLBuffer[] = [];
    function bindNewBuffer(target: number): WebGLBuffer {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error('Unable to allocate sprite buffer.');
      buffers.push(buffer);
      gl.bindBuffer(target, buffer);
      return buffer;
    }
    function dispose(): void {
      gl.deleteProgram(program);
      if (vao) gl.deleteVertexArray(vao);
      for (const buffer of buffers) gl.deleteBuffer(buffer);
    }
    function attribute(location: number, size: number, stride: number, offset: number, rate = 0): void {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 4 * stride, 4 * offset);
      if (rate) gl.vertexAttribDivisor(location, rate);
    }

    try {
      vao = gl.createVertexArray();
      if (!vao) throw new Error('Unable to allocate sprite vertex array.');
      gl.bindVertexArray(vao);
      bindNewBuffer(gl.ARRAY_BUFFER);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
      attribute(0, vertexSize, 0, 0);
      if (indices) {
        bindNewBuffer(gl.ELEMENT_ARRAY_BUFFER);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      }

      const instanceBuffer = bindNewBuffer(gl.ARRAY_BUFFER);
      attribute(1, 3, stride, 0, divisor);
      attribute(2, 4, stride, 3, divisor);
      if (stride === glowStride) attribute(3, 4, stride, markerStride, divisor);
      const viewProjection = gl.getUniformLocation(program, 'u_viewProjection');
      const count = indices?.length ?? vertices.length / vertexSize;
      const indexType = indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
      let capacity = 0;

      return {
        program, dispose,
        bind(matrix: Float32Array, data: Float32Array, instances: number) {
          gl.useProgram(program);
          gl.bindVertexArray(vao);
          gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
          if (data.length > capacity) {
            gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
            capacity = data.length;
          }
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, instances * stride);
          gl.uniformMatrix4fv(viewProjection, false, matrix);
        },
        draw(instances: number) {
          if (indices) gl.drawElementsInstanced(gl.TRIANGLES, count, indexType, 0, instances * divisor);
          else gl.drawArraysInstanced(gl.TRIANGLES, 0, count, instances * divisor);
        },
      };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  function createGlowPass() {
    const pass = createPass(glowVertexSource, glowFragmentSource, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), 2, glowStride, GLOW_LAYERS);
    try {
      const uniforms = ['right', 'up', 'depthDirection'].map(name => gl.getUniformLocation(pass.program, `u_${name}`));
      return { ...pass, uniforms };
    } catch (error) {
      pass.dispose();
      throw error;
    }
  }

  // Subtract the enclosing center before uploading, so the GPU never has to
  // cancel a large local offset against the opposite world translation.
  const vertices = center.some(value => value !== 0)
    ? Float32Array.from(geometry.positions, (value, index) => value - center[index % 3])
    : geometry.positions;
  const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
  const array = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
  let markerPass: ReturnType<typeof createPass>;
  try {
    markerPass = createPass(vertexSource, fragmentSource, vertices, 3, markerStride, 1, geometry.indices);
  } finally {
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, array);
  }

  let glowPass: ReturnType<typeof createGlowPass> | undefined;
  let markerData = new Float32Array(0);
  let glowData = new Float32Array(0);

  return {
    render(viewProjection: Mat4, instances: Iterable<MarkerInstance>, count: number) {
      markerData = reserve(markerData, count * markerStride);
      let markerOffset = 0;
      let glowCount = 0;
      for (const { position, color, brightness, glow, normalization } of instances) {
        for (let axis = 0; axis < 3; axis++) {
          markerData[markerOffset + axis] = position[axis] + center[axis];
          markerData[markerOffset + 3 + axis] = color[axis];
        }
        markerData[markerOffset + 6] = brightness;
        markerOffset += markerStride;

        if (glow.enabled && glow.intensity > 0 && brightness > 0) {
          const offset = glowCount++ * glowStride;
          glowData = reserve(glowData, offset + glowStride);
          glowData.set(position, offset);
          glowData.set(color, offset + 3);
          glowData[offset + 6] = brightness;
          glowData[offset + 7] = glow.radius;
          glowData[offset + 8] = glow.intensity;
          glowData[offset + 9] = glow.falloff;
          glowData[offset + 10] = normalization;
        }
      }

      const matrix = Float32Array.from(viewProjection);
      const previousProgram = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
      const previousVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
      const previousArray = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
      const depthFunc = gl.getParameter(gl.DEPTH_FUNC) as number;
      const depthMask = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean;
      const colorMask = gl.getParameter(gl.COLOR_WRITEMASK) as [boolean, boolean, boolean, boolean];
      const capabilities: number[] = [gl.DEPTH_TEST, gl.BLEND, gl.CULL_FACE, gl.POLYGON_OFFSET_FILL, gl.RASTERIZER_DISCARD];
      if (glowCount) capabilities.push(gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE);
      const enabled = capabilities.map(capability => gl.isEnabled(capability));
      const blend = glowCount ? [
        gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA,
        gl.BLEND_EQUATION_RGB, gl.BLEND_EQUATION_ALPHA,
      ].map(key => gl.getParameter(key) as number) : null;

      try {
        gl.enable(gl.DEPTH_TEST);
        gl.disable(gl.BLEND);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.disable(gl.RASTERIZER_DISCARD);
        gl.depthFunc(gl.LEQUAL);
        gl.depthMask(true);
        gl.colorMask(true, true, true, true);
        markerPass.bind(matrix, markerData, count);
        markerPass.draw(count);

        if (glowCount) {
          const { right, up } = glowBillboardBasis(viewProjection);
          const depth = glowDepthDirection(viewProjection, right, up);
          glowPass ??= createGlowPass();
          gl.enable(gl.BLEND);
          gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
          gl.disable(gl.SAMPLE_COVERAGE);
          gl.depthMask(false);
          gl.blendEquationSeparate(gl.FUNC_ADD, gl.FUNC_ADD);
          gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
          glowPass.bind(matrix, glowData, glowCount);
          gl.uniform3fv(glowPass.uniforms[0], right);
          gl.uniform3fv(glowPass.uniforms[1], up);
          gl.uniform3fv(glowPass.uniforms[2], depth);
          glowPass.draw(glowCount);
        }
      } finally {
        gl.useProgram(previousProgram);
        gl.bindVertexArray(previousVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, previousArray);
        gl.depthFunc(depthFunc);
        gl.depthMask(depthMask);
        gl.colorMask(...colorMask);
        if (blend) {
          gl.blendFuncSeparate(blend[0], blend[1], blend[2], blend[3]);
          gl.blendEquationSeparate(blend[4], blend[5]);
        }
        capabilities.forEach((capability, index) => enabled[index] ? gl.enable(capability) : gl.disable(capability));
      }
    },
    dispose() {
      markerPass.dispose();
      glowPass?.dispose();
    },
  };
}

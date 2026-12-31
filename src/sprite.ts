import { boundsSphere, computeBounds, transformBounds } from './bounds';
import { createBoxGeometry, createSphereGeometry } from './geometry';
import { assertMatrix, assertVec3, identityMatrix, translationMatrix } from './math';
import type { LightingOptions, PointLight, PointLightOptions, PointLightSnapshot } from './lighting';
import type { Bounds3, Geometry, Mat4, MutableVec3, PositionSource, Vec3 } from './types';
import { readPositions, type BufferPositionSource } from './webgl';
import { snapshotTriangles } from './modelGeometry';
import { createTriangleMesh, type TriangleMesh } from './triangleMesh';
import { createLightingGLSL } from './lighting';
import { createShadowMap, type ShadowOptions } from './shadows';
import { FlickerClock, resolveFlicker, resolveGlow, type GlowOptions, type FlickerOptions, type ResolvedGlow, type ResolvedFlicker } from './effects';
import { glowNormalization } from './glow';
import { createMarkerRenderer, type MarkerInstance } from './markers';
import { createMovement, type MovementController, type MovementOptions, type ResolvedMovement, type MovementSphere } from './movement';

export interface ModelSource {
  geometry: Geometry | PositionSource | BufferPositionSource;
  /** Column-major affine local-to-world matrix. Omitted for world-space vertices. */
  worldMatrix?: Mat4 | (() => Mat4);
  /** Exclude simplified bounds proxies or non-casting surfaces. Default: true. */
  castsShadow?: boolean;
  /** Use this triangle list for movement clearance checks. Default: true. */
  obstacle?: boolean;
}

/** Geometry and rendering resources shared by all members. */
export interface LightSpriteGroupOptions {
  /** Built-in shape or borrowed triangle geometry. Default: sphere. */
  marker?: 'sphere' | 'cube' | Geometry;
  /** Built-in diameter / cube side, in world units. Default: 0.1. */
  diameter?: number;
  /** Existing models; their local bounds are calculated automatically. */
  models?: readonly ModelSource[];
  /** Optional cached hard point-light shadows from registered triangle models. */
  shadows?: boolean | ShadowOptions;
}

/** Per-source properties. Omitted seeds follow the order of addition within a group. */
export interface LightSpriteMemberOptions {
  /** World coordinates, in metres by convention. Default: [0, 0, 0]. */
  position?: Vec3;
  light?: PointLightOptions;
  /** Optional soft world-space halo. Disabled by default. */
  glow?: boolean | GlowOptions;
  /** Optional seeded brightness variation. Disabled by default. */
  flicker?: boolean | FlickerOptions;
  /** Random safe wandering in a consumer-supplied virtual sphere or cube. */
  movement?: false | MovementOptions;
}

export interface LightSpriteOptions extends LightSpriteGroupOptions, LightSpriteMemberOptions {}

export interface LightSpriteGroup extends Iterable<LightSpriteSnapshot> {
  readonly size: number;
  readonly lightingGLSL: string;
  /** Add an independent light. Dispose its controller to remove just this member. */
  add(options?: LightSpriteMemberOptions): LightSpriteSnapshot;
  /** Sample model transforms once and advance all members. */
  update(deltaSeconds: number): void;
  /** Draw all markers followed by the active halos. */
  render(camera: { viewProjection: Mat4 }): void;
  getModelBounds(): readonly Bounds3[];
  /** Refresh the shared geometry only if every configured path remains safe. */
  refreshBounds(): void;
  /** Release all members, listeners and group-owned GPU resources. */
  dispose(): void;
}

export interface LightSprite {
  readonly position: Vec3;
  readonly light: PointLight;
  /** Shared light, marker, and glow brightness multiplier. */
  readonly brightness: number;
  /** Whether the consumer should schedule continuing effect frames. */
  readonly isFlickering: boolean;
  readonly glow: Readonly<ResolvedGlow>;
  readonly flicker: Readonly<ResolvedFlicker>;
  readonly isMoving: boolean;
  readonly movement: Readonly<ResolvedMovement> | null;
  readonly movementSphere: MovementSphere;
  /** Include this shader source to match this controller's shadow configuration. */
  readonly lightingGLSL: string;
  setPosition(position: Vec3): void;
  setLight(options: PointLightOptions): void;
  setGlow(options: boolean | GlowOptions): void;
  setFlicker(options: boolean | FlickerOptions): void;
  setMovement(options: boolean | Partial<MovementOptions>): void;
  /** Advance movement and effects once before lighting and rendering a frame. */
  update(deltaSeconds: number): void;
  /** Draw into the current framebuffer and viewport, without clearing either. */
  render(camera: { viewProjection: Mat4 }): void;
  /** Bind the GLSL helper's uniforms, preserving the current program binding. */
  bindLighting(program: WebGLProgram, options?: LightingOptions): void;
  /** Read current model transforms using cached local geometry bounds. */
  getModelBounds(): readonly Bounds3[];
  getMarkerBounds(): Bounds3;
  /** Refresh bounds, collision geometry and shadows after arrays or buffers change. */
  refreshBounds(): void;
  dispose(): void;
}

/** Controller whose vector getters return detached arrays suitable for WebGL. */
export interface LightSpriteSnapshot extends LightSprite {
  readonly position: MutableVec3;
  readonly light: PointLightSnapshot;
}

function positive(value: number, name: string): void {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value <= 0) throw new RangeError(`${name} must fit a finite float32 and be greater than zero.`);
}

function nonnegative(value: number, name: string): void {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value < 0) throw new RangeError(`${name} must fit a finite float32 and be nonnegative.`);
}

function assertPosition(value: Vec3): void {
  assertVec3(value, 'position');
  if (value.some((coordinate) => !Number.isFinite(Math.fround(coordinate)))) {
    throw new RangeError('Position coordinates must fit finite float32 values.');
  }
}

function colorValue(value: Vec3): Vec3 {
  assertVec3(value, 'color');
  if (value.some((channel) => channel < 0 || channel > 1)) throw new RangeError('Color components must be in [0, 1].');
  return [...value];
}

interface ModelGeometry {
  bounds: Bounds3;
  triangles?: PositionSource;
}

function modelGeometry(gl: WebGL2RenderingContext, model: ModelSource): ModelGeometry {
  const source = readPositions(gl, model.geometry);
  const { positions, indices, offset = 0, stride = 3, start = 0 } = source;
  const count = source.count ?? (indices?.length ?? Math.floor((positions.length - offset - 3) / stride) + 1) - start;
  if (count % 3 !== 0) return { bounds: computeBounds(source) };
  // Most glTF meshes already have packed positions. Keep their vertex sharing
  // without a second index remap or widening their local coordinates.
  if (positions instanceof Float32Array && offset === 0 && stride === 3 && start === 0 &&
      count === (indices?.length ?? positions.length / 3) &&
      (!indices || indices instanceof Uint16Array || indices instanceof Uint32Array)) {
    return { bounds: computeBounds(source), triangles: { positions: positions.slice(), indices: indices?.slice() } };
  }
  const triangles = snapshotTriangles(source, Float64Array);
  return { bounds: triangles.bounds, triangles };
}

class MemberState implements MarkerInstance {
  position: Vec3;
  color: Vec3;
  intensity: number;
  range: number;
  glow: ResolvedGlow;
  flicker: ResolvedFlicker;
  clock: FlickerClock;
  movement?: MovementController;
  fieldVersion = 0;
  normalization: number;

  constructor(options: LightSpriteMemberOptions, readonly seed: number, defaultGlowRadius: number) {
    const position = options.position ?? [0, 0, 0];
    assertPosition(position);
    this.position = [...position];
    this.color = colorValue(options.light?.color ?? [1, 1, 1]);
    this.intensity = options.light?.intensity ?? 6;
    this.range = options.light?.range ?? 0;
    nonnegative(this.intensity, 'intensity');
    nonnegative(this.range, 'range');
    this.glow = resolveGlow(options.glow, defaultGlowRadius);
    this.normalization = this.glow.enabled ? glowNormalization(this.glow.falloff) : 0;
    this.flicker = resolveFlicker(options.flicker, undefined, seed);
    this.clock = new FlickerClock(this.flicker);
  }

  get brightness() { return this.clock.brightness; }
}

/** Standalone controllers own a private, single-member group. */
export function createLightSprite(gl: WebGL2RenderingContext, options: LightSpriteOptions = {}): LightSpriteSnapshot {
  const group = createGroup(gl, options, true);
  try {
    return group.add(options);
  } catch (error) {
    group.dispose();
    throw error;
  }
}

/** A growable collection sharing one marker mesh and one set of scene models. */
export function createLightSpriteGroup(gl: WebGL2RenderingContext, options: LightSpriteGroupOptions = {}): LightSpriteGroup {
  return createGroup(gl, options, false);
}

function createGroup(gl: WebGL2RenderingContext, options: LightSpriteGroupOptions, standalone: boolean): LightSpriteGroup {
  if (typeof gl.createVertexArray !== 'function') throw new TypeError('Light Sprite requires a WebGL 2 context.');
  if (gl.isContextLost()) throw new Error('Create Light Sprite after the WebGL context is available.');
  const diameter = options.diameter ?? 0.1;
  positive(diameter, 'diameter');
  const marker = options.marker ?? 'sphere';
  if (typeof marker === 'string' && marker !== 'sphere' && marker !== 'cube') {
    throw new TypeError('marker must be sphere, cube, or triangle geometry.');
  }
  const source = typeof marker === 'string'
    ? marker === 'sphere' ? createSphereGeometry({ radius: diameter / 2 }) : createBoxGeometry({ width: diameter, height: diameter, depth: diameter })
    : marker;
  // Keep a CPU snapshot for restoration; caller-owned arrays/resources stay borrowed.
  const geometry: Geometry = {
    positions: new Float32Array(source.positions),
    indices: source.indices ? source.indices.slice() : undefined,
  };
  const localBounds = computeBounds(geometry);
  const triangleCount = geometry.indices?.length ?? geometry.positions.length / 3;
  if (geometry.positions.length % 3 !== 0 || triangleCount % 3 !== 0) {
    throw new RangeError('Marker geometry must contain complete XYZ triangle vertices or triangle indices.');
  }
  const markerEnclosure = boundsSphere(localBounds);
  const radius = Math.max(markerEnclosure.radius, 0.000001);
  const defaultGlowRadius = Math.min(3.4028234663852886e38, Math.max(1e-6, 2.5 * Math.max(...localBounds.max.map((value, axis) => value - localBounds.min[axis]))));
  const models = [...(options.models ?? [])];
  let geometrySnapshots = models.map(model => modelGeometry(gl, model));
  const movementEnclosure = marker === 'sphere'
    ? { center: [0, 0, 0] as Vec3, radius: Math.max(diameter / 2, 1e-6) }
    : { ...markerEnclosure, radius: Math.max(markerEnclosure.radius, 1e-6) };
  const defaultMatrix = identityMatrix();
  type ObstacleSnapshot = { meshes: (TriangleMesh | undefined)[]; matrices: (number[] | undefined)[]; flags: boolean[]; combined: TriangleMesh[] };
  let obstacleSnapshot: ObstacleSnapshot = { meshes: [], matrices: [], flags: [], combined: [] };
  // Compare only the 16 matrix values in steady frames. Rebuild a mesh
  // only after a change; movement never reads back GPU geometry during updates.
  const sampleObstacles = (local = geometrySnapshots, force = false): ObstacleSnapshot => {
    let next = obstacleSnapshot;
    const writable = () => {
      if (next === obstacleSnapshot) next = {
        meshes: [...next.meshes], matrices: [...next.matrices], flags: [...next.flags], combined: next.combined,
      };
    };
    for (let index = 0; index < models.length; index++) {
      const model = models[index];
      const include = model.obstacle !== false;
      if (!include) {
        if (next.flags[index] !== false) { writable(); next.flags[index] = false; next.meshes[index] = undefined; next.matrices[index] = undefined; }
        continue;
      }
      const matrix = typeof model.worldMatrix === 'function' ? model.worldMatrix() : model.worldMatrix ?? defaultMatrix;
      const previous = next.matrices[index];
      let changed = force || !previous || matrix.length !== 16 || next.flags[index] !== true;
      if (!changed) for (let component = 0; component < 16; component++) {
        if (matrix[component] !== previous![component]) { changed = true; break; }
      }
      if (changed) {
        const { triangles } = local[index];
        if (!triangles) throw new RangeError('Movement obstacles require complete triangles (a draw count divisible by three).');
        assertMatrix(matrix);
        if (matrix[3] !== 0 || matrix[7] !== 0 || matrix[11] !== 0 || matrix[15] !== 1) throw new RangeError('Movement requires an affine matrix');
        const mesh = createTriangleMesh(triangles, matrix);
        const snapshot = Array.from(matrix);
        writable(); next.meshes[index] = mesh; next.matrices[index] = snapshot; next.flags[index] = true;
      }
    }
    if (next !== obstacleSnapshot) next.combined = next.meshes.filter((mesh): mesh is TriangleMesh => mesh !== undefined);
    return next;
  };
  // Every planner borrows the same array, including paused members. Replacing
  // its contents releases old trees without retaining one per paused sprite.
  const field: TriangleMesh[] = [];
  let fieldVersion = 0;
  function installField(next: ObstacleSnapshot) {
    if (next === obstacleSnapshot) return;
    obstacleSnapshot = next;
    field.length = 0;
    for (const mesh of next.combined) field.push(mesh);
    fieldVersion++;
  }

  const members = new Map<LightSpriteSnapshot, MemberState>();
  // Standalone methods can be passed directly to a host as callbacks, as in 2.0.
  let standaloneState: MemberState | undefined;
  let nextSeed = 1;
  const shadowOptions = typeof options.shadows === 'object' ? { ...options.shadows } : {};
  const shadowTexelSize = 1 / (shadowOptions.resolution ?? 512);
  const shadowMap = options.shadows ? createShadowMap(gl, models, shadowOptions, radius) : null;
  let resources: ReturnType<typeof createMarkerRenderer> | null;
  try {
    resources = createMarkerRenderer(gl, geometry, markerEnclosure.center);
  } catch (error) {
    shadowMap?.dispose();
    throw error;
  }
  let disposed = false;
  let uniformCache = new WeakMap<WebGLProgram, Record<string, WebGLUniformLocation | null>>();
  let restorationError: unknown;
  const assertLive = () => {
    if (disposed) throw new Error('Light Sprite has been disposed.');
    if (restorationError) throw new Error('Unable to restore marker resources.', { cause: restorationError });
  };
  const onLost = (event: Event) => {
    event.preventDefault();
    resources = null;
    uniformCache = new WeakMap();
    shadowMap?.contextLost();
  };
  const onRestored = () => {
    try {
      resources = createMarkerRenderer(gl, geometry, markerEnclosure.center);
      shadowMap?.restore();
      restorationError = undefined;
    } catch (error) {
      restorationError = error;
    }
  };
  gl.canvas.addEventListener('webglcontextlost', onLost);
  gl.canvas.addEventListener('webglcontextrestored', onRestored);

  const lightingGLSL = createLightingGLSL(shadowMap !== null);

  function state(member: LightSpriteSnapshot): MemberState {
    assertLive();
    const value = standaloneState ?? members.get(member);
    if (!value) throw new Error('Light Sprite has been disposed.');
    return value;
  }

  function add(input: LightSpriteMemberOptions = {}) {
    assertLive();
    const value = new MemberState(input, nextSeed, defaultGlowRadius);
    if (input.movement) {
      installField(sampleObstacles());
      value.fieldVersion = fieldVersion;
      value.movement = createMovement({ ...input.movement, seed: input.movement.seed ?? nextSeed },
        movementEnclosure, value.position, field);
    }
    const member = new Member();
    members.set(member, value);
    if (standalone) standaloneState = value;
    nextSeed = (nextSeed + 1) >>> 0;
    return member;
  }

  function update(deltaSeconds: number, only?: MemberState) {
    assertLive();
    if (!Number.isFinite(deltaSeconds) || deltaSeconds < 0) throw new RangeError('deltaSeconds must be finite and nonnegative.');
    if (gl.isContextLost() || deltaSeconds === 0) return;
    let sampled = false;
    // Validate before advancing anyone. A moved obstacle may only block the last member.
    const selected = only && [only];
    for (const value of selected ?? members.values()) {
      if (value.clock.active && !Number.isFinite(deltaSeconds * value.flicker.speed)) throw new RangeError('deltaSeconds times flicker.speed must be finite.');
      if (!value.movement?.active) continue;
      if (!sampled) {
        installField(sampleObstacles());
        sampled = true;
      }
      if (value.fieldVersion !== fieldVersion) {
        value.movement.setObstacles(field, false);
        value.fieldVersion = fieldVersion;
      }
    }
    for (const value of selected ?? members.values()) {
      if (value.movement?.active) {
        value.movement.update(deltaSeconds);
        value.position = value.movement.position;
      }
      value.clock.update(deltaSeconds);
    }
  }

  function render({ viewProjection }: { viewProjection: Mat4 }, only?: MemberState) {
    assertLive();
    assertMatrix(viewProjection, 'viewProjection');
    if (Array.from(viewProjection).some(value => !Number.isFinite(Math.fround(value)))) {
      throw new RangeError('viewProjection must fit finite float32 values.');
    }
    if (gl.isContextLost() || !resources || !members.size) return;
    resources.render(viewProjection, only ? [only] : members.values(), only ? 1 : members.size);
  }

  function getModelBounds() {
    assertLive();
    return geometrySnapshots.map(({ bounds }, index) => {
      const matrix = models[index].worldMatrix;
      return transformBounds(bounds, typeof matrix === 'function' ? matrix() : matrix ?? defaultMatrix);
    });
  }

  function refreshBounds() {
    assertLive();
    const next = models.map(model => modelGeometry(gl, model));
    let candidate: ObstacleSnapshot | undefined;
    for (const { movement } of members.values()) {
      if (!movement) continue;
      candidate ??= sampleObstacles(next, true);
      movement.setObstacles(candidate.combined, false);
    }
    shadowMap?.refresh();
    geometrySnapshots = next;
    // With no movers, invalidate the old field for future additions.
    installField(candidate ?? { meshes: [], matrices: [], flags: [], combined: [] });
    for (const value of members.values()) {
      if (!value.movement) continue;
      value.fieldVersion = fieldVersion;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    members.clear();
    standaloneState = undefined;
    models.length = 0;
    geometrySnapshots = [];
    installField({ meshes: [], matrices: [], flags: [], combined: [] });
    gl.canvas.removeEventListener('webglcontextlost', onLost);
    gl.canvas.removeEventListener('webglcontextrestored', onRestored);
    resources?.dispose();
    shadowMap?.dispose();
    resources = null;
    uniformCache = new WeakMap();
  }

  class Member implements LightSpriteSnapshot {
    get position(): MutableVec3 { return [...state(this).position]; }
    get light(): PointLightSnapshot {
      const { position, color, intensity, brightness, range } = state(this);
      return { position: [...position], color: [...color], intensity: intensity * brightness, range };
    }
    get brightness(): number { return state(this).brightness; }
    get isFlickering(): boolean { return state(this).clock.active; }
    get glow(): ResolvedGlow { return { ...state(this).glow }; }
    get flicker(): ResolvedFlicker { return { ...state(this).flicker }; }
    get isMoving(): boolean { return state(this).movement?.active ?? false; }
    get movement(): Readonly<ResolvedMovement> | null { return state(this).movement?.options ?? null; }
    get movementSphere(): MovementSphere {
      const { position } = state(this);
      return { center: [position[0] + movementEnclosure.center[0], position[1] + movementEnclosure.center[1], position[2] + movementEnclosure.center[2]], radius: movementEnclosure.radius, clearance: movementEnclosure.radius * 0.2 };
    }
    get lightingGLSL() { return lightingGLSL; }

    setPosition(position: Vec3) {
      const value = state(this);
      assertPosition(position);
      if (value.movement) {
        installField(sampleObstacles());
        const candidate = createMovement(value.movement.options, movementEnclosure, position, field);
        if (!value.movement.active) candidate.setOptions(false);
        value.movement = candidate;
        value.fieldVersion = fieldVersion;
      }
      value.position = [...position];
    }

    setLight(input: PointLightOptions) {
      const value = state(this);
      const color = input.color === undefined ? value.color : colorValue(input.color);
      const intensity = input.intensity ?? value.intensity;
      const range = input.range ?? value.range;
      nonnegative(intensity, 'intensity');
      nonnegative(range, 'range');
      value.color = color;
      value.intensity = intensity;
      value.range = range;
    }

    setGlow(input: boolean | GlowOptions) {
      const value = state(this);
      value.glow = resolveGlow(input, defaultGlowRadius, value.glow);
      if (value.glow.enabled) value.normalization = glowNormalization(value.glow.falloff);
    }

    setFlicker(input: boolean | FlickerOptions) {
      const value = state(this);
      const next = resolveFlicker(input, value.flicker);
      value.clock.set(next);
      value.flicker = next;
    }

    setMovement(input: boolean | Partial<MovementOptions>) {
      const value = state(this);
      const { movement } = value;
      if (input === false) { movement?.setOptions(false); return; }
      installField(sampleObstacles());
      if (input === true) {
        if (!movement) throw new Error('Configure movement bounds before enabling movement.');
        if (value.fieldVersion !== fieldVersion) movement.setObstacles(field, false);
        movement.setOptions(true);
      } else if (movement && value.fieldVersion === fieldVersion) {
        movement.setOptions(input);
      } else {
        const previous = movement?.options;
        const config = { ...previous, ...input, seed: input.seed ?? previous?.seed ?? value.seed };
        value.movement = createMovement(config as MovementOptions, movementEnclosure, value.position, field);
      }
      value.fieldVersion = fieldVersion;
    }

    update(deltaSeconds: number) { update(deltaSeconds, state(this)); }
    render(camera: { viewProjection: Mat4 }) { render(camera, state(this)); }

    bindLighting(program: WebGLProgram, lighting: LightingOptions = {}) {
      const { position, color, intensity, range, clock } = state(this);
      const ambientValue = lighting.ambient ?? 0.03;
      const ambient: Vec3 = typeof ambientValue === 'number' ? [ambientValue, ambientValue, ambientValue] : ambientValue;
      assertVec3(ambient, 'ambient');
      ambient.forEach((channel) => nonnegative(channel, 'ambient'));
      if (lighting.cameraPosition !== undefined) {
        assertVec3(lighting.cameraPosition, 'cameraPosition');
        if (lighting.cameraPosition.some(value => !Number.isFinite(Math.fround(value)))) throw new RangeError('cameraPosition must fit finite float32 values.');
      }
      if (gl.isContextLost()) return;
      if (!gl.isProgram(program)) throw new TypeError('Lighting program must belong to the supplied WebGL context.');
      if (lighting.refresh) uniformCache.delete(program);
      let uniforms = uniformCache.get(program);
      if (!uniforms) {
        uniforms = Object.fromEntries(['Position', 'Color', 'Intensity', 'Range', 'Radius', 'Ambient', 'CameraPosition', 'ShadowMap', 'ShadowFar', 'ShadowBias', 'ShadowTexelSize', 'ShadowEnabled'].map((name) => [name, gl.getUniformLocation(program, `u_lightSprite${name}`)]));
        if (uniforms.Position === null) {
          throw new Error('Lighting program must use the supplied shading, sampling, or shadow-visibility helpers.');
        }
        uniformCache.set(program, uniforms);
      }
      if (shadowMap && uniforms.ShadowMap === null && lighting.shadows !== false) throw new Error('Shadow-enabled programs must use sprite.lightingGLSL and consume visibility, or bind with shadows: false.');
      if (!shadowMap && uniforms.ShadowMap !== null) throw new Error('A shadow shader requires a shadow-enabled Light Sprite controller.');
      if (uniforms.CameraPosition !== null && lighting.cameraPosition === undefined) throw new Error('This material shader requires cameraPosition in bindLighting(), or an explicit view direction in lightSpriteShade().');
      const shadowEnabled = lighting.shadows !== false && intensity * clock.brightness > 0;
      const shadow = uniforms.ShadowMap === null ? undefined : shadowMap?.update(position, shadowEnabled);
      const previous = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
      try {
        gl.useProgram(program);
        gl.uniform3fv(uniforms.Position, position);
        gl.uniform3fv(uniforms.Color, color);
        gl.uniform1f(uniforms.Intensity, intensity * clock.brightness);
        gl.uniform1f(uniforms.Range, range);
        gl.uniform1f(uniforms.Radius, radius);
        gl.uniform3fv(uniforms.Ambient, ambient);
        if (lighting.cameraPosition !== undefined) gl.uniform3fv(uniforms.CameraPosition, lighting.cameraPosition);
        if (shadow) {
          const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
          try {
            gl.activeTexture(gl.TEXTURE0 + shadow.textureUnit);
            // This unit is reserved for shadows until the consumer finishes drawing.
            gl.bindTexture(gl.TEXTURE_CUBE_MAP, shadow.texture);
            gl.bindSampler(shadow.textureUnit, null);
          } finally {
            gl.activeTexture(activeTexture);
          }
          gl.uniform1i(uniforms.ShadowMap, shadow.textureUnit);
          gl.uniform1f(uniforms.ShadowFar, shadow.far);
          gl.uniform1f(uniforms.ShadowBias, shadow.bias);
          gl.uniform1f(uniforms.ShadowTexelSize, shadowTexelSize);
          gl.uniform1i(uniforms.ShadowEnabled, shadowEnabled ? 1 : 0);
        }
      } finally {
        gl.useProgram(previous);
      }
    }

    getModelBounds() { state(this); return getModelBounds(); }
    getMarkerBounds() { return transformBounds(localBounds, translationMatrix(state(this).position)); }
    refreshBounds() { state(this); refreshBounds(); }
    dispose() {
      members.delete(this);
      if (standalone) dispose();
    }
  }

  return {
    get size() { return members.size; },
    [Symbol.iterator]() { return members.keys(); },
    lightingGLSL, add, getModelBounds, refreshBounds, dispose,
    update: delta => update(delta),
    render: camera => render(camera),
  };
}

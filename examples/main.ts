import {
  createLightSpriteGroup, createLightSpriteMaterial, createProgram, identityMatrix,
  lookAtMatrix, multiplyMatrices, perspectiveMatrix, translationMatrix,
} from '../src/index';
import type { FlickerOptions, Geometry, Mat4, LightSpriteGroup, LightSpriteSnapshot, LightSpriteMaterial, MovementOptions, Range, Vec3 } from '../src/index';
import { createLightBuffer } from './lightBuffer';
import { CAMERA_TARGET, OrbitCamera } from './orbitCamera';
import {
  AMBIENT, LIGHT_INTENSITY, createCylinderGeometry, createFloorGeometry, CYLINDER_CENTERS,
  CYLINDER_COLORS, MARKER_DIAMETER, markerStart, MOVEMENT_BOUNDS,
} from './scene';
import { bindUI } from './ui';
import { clearFieldError, setFieldError } from './ui/fields';
import './styles.css';

bindUI();

const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
const addButton = document.querySelector<HTMLButtonElement>('#add-sprite')!;
const removeButton = document.querySelector<HTMLButtonElement>('#remove-sprite')!;
const countOutput = document.querySelector<HTMLOutputElement>('#sprite-count')!;
const fps = document.querySelector<HTMLOutputElement>('#fps')!;
let spriteCount = 1;
const lightToggle = document.querySelector<HTMLInputElement>('#marker-light')!;
const shadowToggle = document.querySelector<HTMLInputElement>('#shadows')!;
const glowToggle = document.querySelector<HTMLInputElement>('#glow')!;
const flickerToggle = document.querySelector<HTMLInputElement>('#flicker')!;
const movementToggle = document.querySelector<HTMLInputElement>('#movement')!;
const pointerSettings = document.querySelector<HTMLFieldSetElement>('#pointer-settings')!;
const pointerStrength = document.querySelector<HTMLInputElement>('#pointer-strength')!;
const pointerStrengthValue = document.querySelector<HTMLOutputElement>('#pointer-strength-value')!;
const pointerRadius = document.querySelector<HTMLInputElement>('#pointer-radius')!;
const pointerTarget = document.querySelector<HTMLSpanElement>('#pointer-target')!;
const stimulusButton = document.querySelector<HTMLButtonElement>('#stimulus')!;
const stimulusStatus = document.querySelector<HTMLSpanElement>('#stimulus-status')!;
const movementTransition = document.querySelector<HTMLInputElement>('#movement-transition')!;
const flickerTransition = document.querySelector<HTMLInputElement>('#flicker-transition')!;
const transitionInputs = [movementTransition, flickerTransition];
const alertFlicker: FlickerOptions = {
  depth: 0.82, dimDuration: 0.11, recoveryDuration: 0.26, steadyDuration: 0.03,
  burst: { probability: 0 },
};
const resetMarkerButton = document.querySelector<HTMLButtonElement>('#reset-marker')!;
const glowRadius = document.querySelector<HTMLInputElement>('#glow-radius')!;
const glowIntensity = document.querySelector<HTMLInputElement>('#glow-intensity')!;
const glowInputs = [glowRadius, glowIntensity];
const flickerSettings = document.querySelector<HTMLFieldSetElement>('#flicker-settings')!;
const burstProbability = document.querySelector<HTMLInputElement>('#burst-probability')!;
const flickerSeed = document.querySelector<HTMLInputElement>('#flicker-seed')!;
const flickerRanges = [
  rangeInput('flicker-depth', 100),
  rangeInput('flicker-dim', 1, 'seconds'),
  rangeInput('flicker-recovery', 1, 'seconds'),
  rangeInput('flicker-steady', 1, 'seconds'),
  rangeInput('burst-count'),
  rangeInput('burst-interval', 1, 'seconds'),
];
let flickerOptions: FlickerOptions = {};
const movementSettings = document.querySelector<HTMLFieldSetElement>('#movement-settings')!;
const stopProbability = document.querySelector<HTMLInputElement>('#movement-probability')!;
const movementSeed = document.querySelector<HTMLInputElement>('#movement-seed')!;
const movementRanges = [
  rangeInput('movement-speed', 1, 'positive'),
  rangeInput('movement-distance', 1, 'positive'),
  rangeInput('movement-angle'),
  rangeInput('movement-duration', 1, 'seconds'),
];
type DemoMovementOptions = Omit<MovementOptions, 'bounds' | 'influence'>;
type Influence = NonNullable<MovementOptions['influence']>;
let movementOptions: DemoMovementOptions = {
  speed: [0.45, 0.8], distance: [0.8, 2], turnAngle: [20, 110],
  stop: { probability: 0.25, duration: [0.2, 0.8] },
};
const resetButton = document.querySelector<HTMLButtonElement>('#reset-view')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const camera = new OrbitCamera();
const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });

const vertexSource = `#version 300 es
precision highp float;
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
uniform mat4 world;
uniform mat4 viewProjection;
out vec3 worldPosition;
out vec3 worldNormal;
void main() {
  vec4 p = world * vec4(position, 1.0);
  worldPosition = p.xyz;
  worldNormal = mat3(world) * normal;
  gl_Position = viewProjection * p;
}`;
const fragmentSource = (lightingGLSL: string) => `#version 300 es
precision highp float;
in vec3 worldPosition;
in vec3 worldNormal;
uniform vec3 baseColor;
uniform float roughness;
uniform vec3 specularReflectance;
uniform bool ambientOnly;
uniform bool accumulate;
uniform bool combine;
uniform highp sampler2D extraLights;
out vec4 fragmentColor;
${lightingGLSL}
void main() {
  LightSpriteMaterial material = lightSpriteMaterial(baseColor, roughness, specularReflectance);
  vec3 lit = ambientOnly ? baseColor * ${AMBIENT} : lightSpriteShade(material, worldPosition, normalize(worldNormal));
  if (accumulate) {
    fragmentColor = vec4(lit, 1.0);
    return;
  }
  if (combine) lit += texelFetch(extraLights, ivec2(gl_FragCoord.xy), 0).rgb;
  fragmentColor = vec4(lightSpriteLinearToSRGB(lightSpriteToneMap(lit)), 1.0);
}`;

interface Mesh { vao: WebGLVertexArrayObject; count: number; }
interface Renderer {
  draw(viewProjection: Mat4, deltaSeconds: number): void;
  configureGlow(): void;
  configureFlicker(): void;
  configureMovement(options: boolean | DemoMovementOptions): void;
  configureStimulus(active: boolean): void;
  configureInfluence(next: Influence | null): void;
  setCount(count: number): void;
  resetMarkers(): void;
  readonly animated: boolean;
  dispose(): void;
}

function syncEffectLabels(): void {
  document.querySelector<HTMLOutputElement>('#glow-radius-value')!.value = `${glowRadius.value} cm`;
  document.querySelector<HTMLOutputElement>('#glow-intensity-value')!.value = Number(glowIntensity.value).toFixed(1);
  glowRadius.disabled = glowIntensity.disabled = !glowToggle.checked;
  flickerSettings.disabled = !flickerToggle.checked;
  movementSettings.disabled = !movementToggle.checked;
}

type RangePrecision = 'positive' | 'seconds';

function rangeInput(id: string, scale = 1, precision?: RangePrecision) {
  return {
    min: document.querySelector<HTMLInputElement>(`#${id}-min`)!,
    max: document.querySelector<HTMLInputElement>(`#${id}-max`)!,
    scale, precision,
  };
}

function settingsErrors(settings: HTMLFieldSetElement, ranges: ReturnType<typeof rangeInput>[]): Map<HTMLInputElement, string> {
  const errors = new Map<HTMLInputElement, string>();
  for (const input of settings.querySelectorAll<HTMLInputElement>('input[type="number"]')) {
    if (!input.validity.valid) errors.set(input, input.validationMessage);
  }
  for (const { min, max, scale, precision } of ranges) {
    for (const input of [min, max]) {
      if (errors.has(input) || !input.value) continue;
      const value = input.valueAsNumber;
      const rounded = Math.fround(value);
      if (precision === 'positive' && (rounded <= 0 || !Number.isFinite(rounded))) {
        errors.set(input, 'Enter a positive value within the supported range.');
      }
      if (precision === 'seconds' && value > 0) {
        if (!Number.isFinite(rounded)) errors.set(input, 'Enter a shorter time.');
        else if (rounded === 0) errors.set(input, 'Enter zero or a larger time.');
      }
    }
    if (!errors.has(min) && !errors.has(max) && max.value &&
        max.valueAsNumber / scale <= min.valueAsNumber / scale) {
      errors.set(max, 'Enter a maximum greater than the minimum, or leave it blank.');
    }
  }
  return errors;
}

function showSettingsErrors(settings: HTMLFieldSetElement, errors?: Map<HTMLInputElement, string>): void {
  for (const input of settings.querySelectorAll<HTMLInputElement>('input[type="number"]')) {
    const message = errors?.get(input);
    if (message) setFieldError(input, message);
    else clearFieldError(input);
  }
}

function readRange({ min, max, scale }: ReturnType<typeof rangeInput>): Range {
  const minimum = min.valueAsNumber / scale;
  return max.value ? [minimum, max.valueAsNumber / scale] : minimum;
}

function readMovementSettings(): DemoMovementOptions | undefined {
  const errors = settingsErrors(movementSettings, movementRanges);
  showSettingsErrors(movementSettings, errors);
  if (errors.size) return;
  const [speed, distance, turnAngle, duration] = movementRanges.map(readRange);
  return {
    speed, distance, turnAngle,
    stop: { probability: stopProbability.valueAsNumber / 100, duration },
    ...(movementSeed.value ? { seed: movementSeed.valueAsNumber } : {}),
  };
}

function readFlickerSettings(): boolean {
  const errors = settingsErrors(flickerSettings, flickerRanges);
  const [depth, dimDuration, recoveryDuration, steadyDuration, count, interval] = flickerRanges.map(readRange);
  const [, dim, recovery] = flickerRanges;
  if (dimDuration === 0 && recoveryDuration === 0 && !errors.has(dim.max) && !errors.has(recovery.max)) {
    errors.set(dim.min, 'Enter a positive dim time or set a positive recovery time.');
    errors.set(recovery.min, 'Enter a positive recovery time or set a positive dim time.');
  }
  showSettingsErrors(flickerSettings, errors);
  if (errors.size) return false;
  flickerOptions = {
    depth, dimDuration, recoveryDuration, steadyDuration,
    burst: { probability: burstProbability.valueAsNumber / 100, count, interval },
    ...(flickerSeed.value ? { seed: flickerSeed.valueAsNumber } : {}),
  };
  return true;
}

function alertMovement(): DemoMovementOptions {
  const speed = movementOptions.speed ?? 0.8;
  const maximum = typeof speed === 'number' ? speed : speed[1];
  return {
    ...movementOptions,
    speed: Math.max(2.4, Number.isFinite(Math.fround(maximum * 3)) ? maximum * 3 : maximum),
    stop: { ...movementOptions.stop, probability: 0 },
  };
}

function syncCount(): void {
  countOutput.value = spriteCount === 1 ? '1 sprite' : `${spriteCount} sprites`;
  resetMarkerButton.textContent = spriteCount === 1 ? 'Reset marker' : 'Reset markers';
  removeButton.disabled = resetMarkerButton.disabled = stimulusButton.disabled = spriteCount === 0;
}

function disableControls(disabled: boolean): void {
  pointerSettings.disabled = disabled;
  for (const control of [addButton, removeButton, lightToggle, shadowToggle, glowToggle, flickerToggle, movementToggle, resetButton, resetMarkerButton, stimulusButton, ...transitionInputs]) control.disabled = disabled;
  if (disabled) {
    glowInputs.forEach(input => { input.disabled = true; });
    flickerSettings.disabled = movementSettings.disabled = true;
    clearFieldError(pointerRadius);
    showSettingsErrors(flickerSettings);
    showSettingsErrors(movementSettings);
  } else { syncCount(); syncEffectLabels(); }
}

function createRenderer(context: WebGL2RenderingContext): Renderer {
  const buffers: WebGLBuffer[] = [];
  const vaos: WebGLVertexArrayObject[] = [];
  let program: WebGLProgram | undefined;
  let sprites: LightSpriteGroup | undefined;
  let extraLights: ReturnType<typeof createLightBuffer> | undefined;
  const dispose = () => {
    sprites?.dispose();
    extraLights?.dispose();
    buffers.forEach(buffer => context.deleteBuffer(buffer));
    vaos.forEach(vao => context.deleteVertexArray(vao));
    if (program) context.deleteProgram(program);
  };
  try {
    const upload = (geometry: Geometry & { normals: Float32Array; indices: Uint16Array }): Mesh => {
      const vao = context.createVertexArray();
      if (!vao) throw new Error('Could not create scene geometry.');
      vaos.push(vao);
      context.bindVertexArray(vao);
      for (const [location, data] of [[0, geometry.positions], [1, geometry.normals]] as const) {
        const buffer = context.createBuffer();
        if (!buffer) throw new Error('Could not create scene buffers.');
        buffers.push(buffer);
        context.bindBuffer(context.ARRAY_BUFFER, buffer);
        context.bufferData(context.ARRAY_BUFFER, data, context.STATIC_DRAW);
        context.enableVertexAttribArray(location);
        context.vertexAttribPointer(location, 3, context.FLOAT, false, 0, 0);
      }
      const indexBuffer = context.createBuffer();
      if (!indexBuffer) throw new Error('Could not create scene indices.');
      buffers.push(indexBuffer);
      context.bindBuffer(context.ELEMENT_ARRAY_BUFFER, indexBuffer);
      context.bufferData(context.ELEMENT_ARRAY_BUFFER, geometry.indices, context.STATIC_DRAW);
      context.bindVertexArray(null);
      return { vao, count: geometry.indices.length };
    };
    const cylinderGeometry = createCylinderGeometry();
    const floorGeometry = createFloorGeometry();
    const cylinder = upload(cylinderGeometry);
    const floor = upload(floorGeometry);
    const worlds = CYLINDER_CENTERS.map(center => translationMatrix(center));
    const group = createLightSpriteGroup(context, {
      diameter: MARKER_DIAMETER, shadows: true,
      models: [...worlds.map(worldMatrix => ({ geometry: cylinderGeometry, worldMatrix })), { geometry: floorGeometry, castsShadow: false }],
    });
    sprites = group;
    const members: LightSpriteSnapshot[] = [];
    let reacting = false;
    let influence: Influence | null = null;
    let influenceNeedsReset = false;
    const influenceTransition = { transition: 0.15 };
    const glow = () => glowToggle.checked ? { radius: Number(glowRadius.value) / 100, intensity: Number(glowIntensity.value) } : false;
    const flicker = () => flickerToggle.checked ? flickerOptions : false;
    const applyStimulus = (member: LightSpriteSnapshot) => {
      if (movementToggle.checked) {
        member.setMovement(reacting ? alertMovement() : movementOptions, { transition: movementTransition.valueAsNumber });
      }
      member.setFlicker(reacting ? alertFlicker : flicker(), { transition: flickerTransition.valueAsNumber });
    };
    const setCount = (count: number) => {
      while (members.length > count) members.pop()!.dispose();
      while (members.length < count) {
        const member = group.add({
          position: markerStart(members.length),
          light: { intensity: LIGHT_INTENSITY, range: 8 },
          glow: glow(), flicker: flicker(),
          movement: { bounds: MOVEMENT_BOUNDS, ...movementOptions },
        });
        if (!movementToggle.checked) member.setMovement(false);
        if (reacting) applyStimulus(member);
        if (influence) member.setMovement({ influence }, influenceTransition);
        members.push(member);
      }
    };
    setCount(spriteCount);
    const surfaceProgram = createProgram(context, vertexSource, fragmentSource(group.lightingGLSL));
    program = surfaceProgram;
    const worldLocation = context.getUniformLocation(surfaceProgram, 'world');
    const viewProjectionLocation = context.getUniformLocation(surfaceProgram, 'viewProjection');
    const colorLocation = context.getUniformLocation(surfaceProgram, 'baseColor');
    const roughnessLocation = context.getUniformLocation(surfaceProgram, 'roughness');
    const reflectanceLocation = context.getUniformLocation(surfaceProgram, 'specularReflectance');
    const floorMaterial = createLightSpriteMaterial({ baseColor: [0.23, 0.27, 0.33], roughness: 0.85 });
    const cylinderMaterials = CYLINDER_COLORS.map((baseColor, index) => createLightSpriteMaterial({ baseColor, roughness: index === 0 ? 0.75 : 0.25, specularReflectance: index === 0 ? 0.04 : 0.08 }));
    const drawMesh = (mesh: Mesh, world: Mat4, material: LightSpriteMaterial) => {
      context.uniformMatrix4fv(worldLocation, false, new Float32Array(world));
      context.uniform3fv(colorLocation, material.baseColor);
      context.uniform1f(roughnessLocation, material.roughness);
      context.uniform3fv(reflectanceLocation, material.specularReflectance);
      context.bindVertexArray(mesh.vao);
      context.drawElements(context.TRIANGLES, mesh.count, context.UNSIGNED_SHORT, 0);
    };
    const ambientOnly = context.getUniformLocation(surfaceProgram, 'ambientOnly');
    const accumulate = context.getUniformLocation(surfaceProgram, 'accumulate');
    const combine = context.getUniformLocation(surfaceProgram, 'combine');
    context.useProgram(surfaceProgram);
    context.uniform1i(context.getUniformLocation(surfaceProgram, 'extraLights'), 1);
    const floorWorld = identityMatrix();
    const drawSurfaces = () => {
      drawMesh(floor, floorWorld, floorMaterial);
      worlds.forEach((world, index) => drawMesh(cylinder, world, cylinderMaterials[index]));
    };
    return {
      dispose,
      configureGlow() {
        const options = glow();
        for (const member of group) member.setGlow(options);
      },
      configureFlicker() {
        if (reacting) return;
        const options = flicker();
        for (const member of group) member.setFlicker(options);
      },
      configureMovement(options) {
        if (options === false && influenceNeedsReset) {
          for (const member of members) member.setMovement({ influence: null });
          influence = null;
          influenceNeedsReset = false;
        }
        const next = reacting && options !== false ? alertMovement() : options;
        for (const member of group) member.setMovement(next);
      },
      configureStimulus(active) {
        reacting = active;
        for (const member of group) applyStimulus(member);
      },
      configureInfluence(next) {
        if (!movementToggle.checked || (!next && !influence)) return;
        const previous = influence;
        if (next && previous && next.strength === previous.strength && next.radius === previous.radius) {
          if (next.point.some((coordinate, axis) => coordinate !== previous.point[axis])) {
            for (const member of members) member.setInfluencePoint(next.point);
          }
        } else {
          for (const member of members) member.setMovement({ influence: next }, influenceTransition);
        }
        influence = next;
        influenceNeedsReset ||= next !== null;
      },
      setCount,
      resetMarkers() { members.forEach((member, index) => member.setPosition(markerStart(index))); },
      get animated() { return members.some(member => member.isFlickering || member.isMoving); },
      draw(viewProjection, deltaSeconds) {
        group.update(deltaSeconds);
        context.viewport(0, 0, canvas.width, canvas.height);
        context.enable(context.DEPTH_TEST);
        context.depthFunc(context.LESS);
        context.depthMask(true);
        context.disable(context.BLEND);
        context.disable(context.CULL_FACE);
        context.useProgram(surfaceProgram);
        context.uniformMatrix4fv(viewProjectionLocation, false, new Float32Array(viewProjection));
        const count = lightToggle.checked ? group.size : 0;
        const lighting = { shadows: shadowToggle.checked, cameraPosition: camera.eye };
        context.uniform1i(ambientOnly, count === 0 ? 1 : 0);
        context.uniform1i(combine, count > 1 ? 1 : 0);
        // Bind and draw each additional light before the next overwrites the shared shadow map.
        if (count > 1) {
          extraLights ??= createLightBuffer(context);
          context.activeTexture(context.TEXTURE1);
          extraLights.begin();
          context.uniform1i(accumulate, 1);
          for (let index = 1; index < count; index++) {
            if (index === 2) {
              context.depthFunc(context.EQUAL);
              context.depthMask(false);
              context.enable(context.BLEND);
              context.blendFunc(context.ONE, context.ONE);
            }
            members[index].bindLighting(surfaceProgram, { ...lighting, ambient: 0 });
            drawSurfaces();
          }
          extraLights.finish();
          context.uniform1i(accumulate, 0);
          context.disable(context.BLEND);
          context.depthMask(true);
          context.depthFunc(context.LESS);
        }
        // Apply ambient and tone mapping once, keeping the canvas depth for the marker batch.
        context.clearColor(0.028, 0.037, 0.055, 1);
        context.clear(context.COLOR_BUFFER_BIT | context.DEPTH_BUFFER_BIT);
        if (count) members[0].bindLighting(surfaceProgram, { ...lighting, ambient: AMBIENT });
        drawSurfaces();
        context.bindVertexArray(null);
        group.render({ viewProjection });
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

if (!gl) {
  status.textContent = 'This scene needs WebGL2. Try a browser with hardware acceleration enabled.';
  disableControls(true);
} else {
  const context = gl;
  let renderer: Renderer | undefined;
  let frame = 0;
  let suspended = false;
  let lastTime: number | undefined;
  let pointer: { id: number; x: number; y: number } | undefined;
  let hover: { x: number; y: number } | undefined;
  let influenceDirty = false;
  let influenceSettings: Omit<Influence, 'point'> | null = null;
  let stimulusHold: { pointerId: number } | { key: string } | undefined;

  let sampleStart: number | undefined;
  let frameCount = 0;
  const resetFPS = () => {
    sampleStart = undefined;
    frameCount = 0;
    fps.value = '— FPS';
  };
  const recordFrame = (timestamp: number) => {
    // The first draw establishes the baseline. Count only complete frame intervals.
    if (sampleStart === undefined) {
      sampleStart = timestamp;
      return;
    }
    frameCount++;
    const elapsed = timestamp - sampleStart;
    if (elapsed < 1000) return;
    fps.value = `${(frameCount * 1000 / elapsed).toFixed(1)} FPS`;
    sampleStart = timestamp;
    frameCount = 0;
  };

  const hidePointerTarget = () => {
    canvas.removeAttribute('data-influence');
    pointerTarget.hidden = true;
  };
  const clearInfluence = () => {
    renderer?.configureInfluence(null);
    hidePointerTarget();
  };
  const updateInfluence = (rect: DOMRect, projection: Mat4, view: Mat4) => {
    influenceDirty = false;
    if (!hover || !influenceSettings || !movementToggle.checked || pointer || spriteCount === 0 ||
        !rect.width || !rect.height || document.elementFromPoint(hover.x, hover.y) !== canvas) {
      clearInfluence();
      return;
    }
    const x = hover.x - rect.left;
    const y = hover.y - rect.top;
    // Unproject onto the view plane through the orbit target using the same
    // perspective scales and world-space camera axes as the renderer.
    const depth = camera.distance;
    const horizontal = (2 * x / rect.width - 1) * depth / projection[0];
    const vertical = (1 - 2 * y / rect.height) * depth / projection[5];
    const point: Vec3 = [
      CAMERA_TARGET[0] + horizontal * view[0] + vertical * view[1],
      CAMERA_TARGET[1] + horizontal * view[4] + vertical * view[5],
      CAMERA_TARGET[2] + horizontal * view[8] + vertical * view[9],
    ];
    renderer?.configureInfluence({ ...influenceSettings, point });
    pointerTarget.style.left = `${x}px`;
    pointerTarget.style.top = `${y}px`;
    pointerTarget.dataset.mode = influenceSettings.strength > 0 ? 'attract' : 'repel';
    pointerTarget.hidden = false;
    canvas.setAttribute('data-influence', '');
  };
  const redraw = () => {
    if (frame || suspended || document.hidden || !renderer || context.isContextLost()) return;
    frame = requestAnimationFrame(timestamp => {
      frame = 0;
      if (suspended || document.hidden || !renderer || context.isContextLost()) { lastTime = undefined; return; }
      const deltaSeconds = lastTime === undefined ? 0 : Math.max(0, (timestamp - lastTime) / 1000);
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      const width = Math.max(1, Math.round(rect.width * ratio));
      const height = Math.max(1, Math.round(rect.height * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        resetFPS();
      }
      const projection = perspectiveMatrix(Math.PI / 4, width / height, 0.1, 100);
      const view = lookAtMatrix(camera.eye, CAMERA_TARGET);
      if (influenceDirty) updateInfluence(rect, projection, view);
      renderer.draw(multiplyMatrices(projection, view), deltaSeconds);
      if (renderer.animated) {
        lastTime = timestamp;
        recordFrame(timestamp);
        redraw();
      } else {
        // A release can finish the last fade during this draw. The next
        // stimulus starts its own clock, without counting the idle time.
        lastTime = undefined;
        resetFPS();
      }
    });
  };
  const refreshInfluence = () => {
    if (hover && influenceSettings && movementToggle.checked && spriteCount > 0) {
      influenceDirty = true;
      redraw();
    }
  };
  const forgetPointer = () => {
    hover = undefined;
    influenceDirty = false;
    clearInfluence();
  };
  const trackMouse = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || event.buttons !== 0 || pointer) return;
    hover = { x: event.clientX, y: event.clientY };
    refreshInfluence();
  };
  const readInfluenceSettings = () => {
    const mode = pointerSettings.querySelector<HTMLInputElement>('input[name="pointer-mode"]:checked')?.value;
    const radius = pointerRadius.value ? pointerRadius.valueAsNumber : undefined;
    const rounded = radius === undefined ? undefined : Math.fround(radius);
    const error = !pointerRadius.validity.valid ? pointerRadius.validationMessage :
      rounded !== undefined && (!Number.isFinite(rounded) || rounded <= 0) ?
        'Enter a positive radius within the supported range, or leave it blank.' : '';
    if (error) setFieldError(pointerRadius, error);
    else clearFieldError(pointerRadius);
    pointerStrengthValue.value = `${pointerStrength.value}%`;
    if (!mode || mode === 'off') {
      influenceSettings = null;
      clearInfluence();
    } else if (!error) {
      influenceSettings = {
        strength: (mode === 'attract' ? 1 : -1) * pointerStrength.valueAsNumber / 100,
        ...(radius === undefined ? {} : { radius }),
      };
      refreshInfluence();
    }
  };
  pointerSettings.addEventListener('input', readInfluenceSettings);
  const boot = () => {
    if (suspended || context.isContextLost() || renderer) return;
    try {
      syncEffectLabels();
      if (flickerToggle.checked) readFlickerSettings();
      if (movementToggle.checked) {
        const options = readMovementSettings();
        if (options) movementOptions = options;
      }
      renderer = createRenderer(context);
      status.textContent = '';
      disableControls(false);
      readInfluenceSettings();
      redraw();
    } catch (error) {
      console.error(error);
      status.textContent = 'The scene could not start. Reload the page to try again.';
      disableControls(true);
    }
  };
  const stop = () => {
    endStimulus();
    hover = undefined;
    influenceDirty = false;
    hidePointerTarget();
    cancelAnimationFrame(frame);
    frame = 0;
    lastTime = undefined;
    resetFPS();
    renderer?.dispose();
    renderer = undefined;
    const capturedPointer = pointer?.id;
    pointer = undefined;
    if (capturedPointer !== undefined && canvas.hasPointerCapture(capturedPointer)) {
      canvas.releasePointerCapture(capturedPointer);
    }
  };
  const endPointer = (event: PointerEvent) => {
    if (pointer?.id !== event.pointerId) return;
    pointer = undefined;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    if (event.type === 'pointerup') trackMouse(event);
  };
  canvas.addEventListener('pointerenter', trackMouse);
  canvas.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') forgetPointer(); });
  canvas.addEventListener('pointerdown', event => {
    if (pointer || !event.isPrimary || event.button !== 0) return;
    forgetPointer();
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  canvas.addEventListener('pointermove', event => {
    if (pointer?.id !== event.pointerId) { trackMouse(event); return; }
    camera.orbit(event.clientX - pointer.x, event.clientY - pointer.y);
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    redraw();
  });
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('lostpointercapture', endPointer);
  canvas.addEventListener('keydown', event => {
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12],
    };
    const delta = deltas[event.key];
    if (!delta) return;
    event.preventDefault();
    camera.orbit(...delta);
    refreshInfluence();
    redraw();
  });
  resetButton.addEventListener('click', () => { camera.reset(); refreshInfluence(); redraw(); });
  const settingsChanged = () => {
    resetFPS();
    if (!renderer?.animated) lastTime = undefined;
    redraw();
  };
  const setStimulus = (active: boolean) => {
    stimulusButton.toggleAttribute('data-active', active);
    stimulusStatus.textContent = active ? 'Stimulus active' : 'Stimulus idle';
    renderer?.configureStimulus(active);
    settingsChanged();
  };
  const endStimulus = () => {
    const hold = stimulusHold;
    if (!hold) return;
    stimulusHold = undefined;
    if ('pointerId' in hold && stimulusButton.hasPointerCapture(hold.pointerId)) {
      stimulusButton.releasePointerCapture(hold.pointerId);
    }
    setStimulus(false);
  };
  stimulusButton.addEventListener('pointerdown', event => {
    if (stimulusHold || stimulusButton.disabled || !event.isPrimary || event.button !== 0) return;
    stimulusButton.focus({ preventScroll: true });
    stimulusButton.setPointerCapture(event.pointerId);
    stimulusHold = { pointerId: event.pointerId };
    setStimulus(true);
  });
  const endStimulusPointer = (event: PointerEvent) => {
    if (stimulusHold && 'pointerId' in stimulusHold && stimulusHold.pointerId === event.pointerId) endStimulus();
  };
  stimulusButton.addEventListener('pointerup', endStimulusPointer);
  stimulusButton.addEventListener('pointercancel', endStimulusPointer);
  stimulusButton.addEventListener('lostpointercapture', endStimulusPointer);
  stimulusButton.addEventListener('contextmenu', event => event.preventDefault());
  stimulusButton.addEventListener('keydown', event => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    if (event.repeat || stimulusHold || stimulusButton.disabled) return;
    stimulusHold = { key: event.key };
    setStimulus(true);
  });
  stimulusButton.addEventListener('keyup', event => {
    if (stimulusHold && 'key' in stimulusHold && stimulusHold.key === event.key) {
      event.preventDefault();
      endStimulus();
    }
  });
  stimulusButton.addEventListener('blur', endStimulus);
  window.addEventListener('blur', () => { endStimulus(); forgetPointer(); });
  for (const input of transitionInputs) {
    const output = document.querySelector<HTMLOutputElement>(`#${input.id}-value`)!;
    input.addEventListener('input', () => { output.value = `${input.valueAsNumber.toFixed(2)} s`; });
  }
  const changeCount = (delta: number) => {
    if (!renderer) return;
    const count = Math.max(0, spriteCount + delta);
    renderer.setCount(count);
    spriteCount = count;
    syncCount();
    if (!count) {
      clearInfluence();
      endStimulus();
      addButton.focus({ preventScroll: true });
    } else refreshInfluence();
    settingsChanged();
  };
  addButton.addEventListener('click', () => changeCount(1));
  removeButton.addEventListener('click', () => changeCount(-1));
  lightToggle.addEventListener('change', settingsChanged);
  shadowToggle.addEventListener('change', settingsChanged);
  const applyGlow = () => {
    renderer?.configureGlow();
    syncEffectLabels();
    settingsChanged();
  };
  const applyFlicker = () => {
    renderer?.configureFlicker();
    settingsChanged();
  };
  glowToggle.addEventListener('change', applyGlow);
  glowInputs.forEach(input => input.addEventListener('input', applyGlow));
  flickerToggle.addEventListener('change', () => {
    flickerSettings.disabled = !flickerToggle.checked;
    if (flickerToggle.checked) readFlickerSettings();
    else showSettingsErrors(flickerSettings);
    applyFlicker();
  });
  flickerSettings.addEventListener('input', () => {
    if (readFlickerSettings()) applyFlicker();
  });
  const applyMovement = () => {
    const options = readMovementSettings();
    if (!options) return false;
    movementOptions = options;
    renderer?.configureMovement(options);
    settingsChanged();
    return true;
  };
  movementToggle.addEventListener('change', () => {
    movementSettings.disabled = !movementToggle.checked;
    if (movementToggle.checked) {
      refreshInfluence();
      if (applyMovement()) return;
    } else {
      showSettingsErrors(movementSettings);
      hidePointerTarget();
    }
    renderer?.configureMovement(movementToggle.checked);
    settingsChanged();
  });
  movementSettings.addEventListener('input', applyMovement);
  resetMarkerButton.addEventListener('click', () => { renderer?.resetMarkers(); lastTime = undefined; settingsChanged(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { endStimulus(); forgetPointer(); }
    cancelAnimationFrame(frame);
    frame = 0;
    lastTime = undefined;
    resetFPS();
    if (!document.hidden) redraw();
  });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    stop();
    disableControls(true);
    status.textContent = 'The scene is paused while the graphics connection recovers.';
  });
  canvas.addEventListener('webglcontextrestored', boot);
  const resize = () => { refreshInfluence(); redraw(); };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  window.addEventListener('resize', resize);
  window.addEventListener('scroll', refreshInfluence, { passive: true });
  window.addEventListener('pagehide', () => { suspended = true; stop(); observer.disconnect(); });
  window.addEventListener('pageshow', () => { suspended = false; observer.observe(canvas); boot(); });
  boot();
}

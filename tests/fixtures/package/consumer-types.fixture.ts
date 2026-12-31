import {
  createLightSprite,
  createLightSpriteGroup,
  type LightSpriteGroup,
  type LightSpriteGroupOptions,
  type LightSpriteMemberOptions,
  createLightSpriteMaterial,
  type LightSprite,
  type LightSpriteMaterial,
  type LightSpriteMaterialSnapshot,
  type LightSpriteSnapshot,
  type LightingOptions,
  type MaterialOptions,
  type MovementOptions,
  type MovementInfluence,
  type MutableVec3,
  type Range,
  type TransitionOptions,
  type ResolvedMovement,
  type PointLight,
  type PointLightOptions,
  type PointLightSnapshot,
  type Vec3,
} from 'light-sprite';

declare const gl: WebGL2RenderingContext;
declare const program: WebGLProgram;
const readonlyVector = [0.2, 0.3, 0.4] as const;
const vector: Vec3 = readonlyVector;
// @ts-expect-error Vec3 remains a readonly input tuple.
vector[0] = 1;

const materialOptions: MaterialOptions = {
  baseColor: readonlyVector,
  specularReflectance: readonlyVector,
};
const material = createLightSpriteMaterial(materialOptions);
gl.uniform3fv(null, material.baseColor);
gl.uniform3fv(null, material.specularReflectance);
const materialSnapshot: LightSpriteMaterialSnapshot = material;
const materialContract: LightSpriteMaterial = materialSnapshot;
const structuralMaterial: LightSpriteMaterial = {
  baseColor: readonlyVector,
  roughness: 0.5,
  specularReflectance: readonlyVector,
};
createLightSpriteMaterial(structuralMaterial);
createLightSpriteMaterial({ specularReflectance: 0.04 });

const lightOptions: PointLightOptions = { color: readonlyVector };
const sprite = createLightSprite(gl, { position: readonlyVector, light: lightOptions });
gl.uniform3fv(null, sprite.position);
gl.uniform3fv(null, sprite.light.position);
gl.uniform3fv(null, sprite.light.color);
const mutableVector: MutableVec3 = sprite.position;
const spriteSnapshot: LightSpriteSnapshot = sprite;
const spriteContract: LightSprite = spriteSnapshot;
const lightSnapshot: PointLightSnapshot = sprite.light;
const lightContract: PointLight = lightSnapshot;
const structuralLight: PointLight = {
  position: readonlyVector,
  color: readonlyVector,
  intensity: 6,
  range: 0,
};
sprite.setPosition(readonlyVector);
sprite.setLight(structuralLight);
const lightingOptions: LightingOptions = { cameraPosition: readonlyVector, ambient: readonlyVector };
sprite.bindLighting(program, lightingOptions);

const shared: LightSpriteGroupOptions = { marker: 'cube', models: [] };
const steadyDuration = [0.4, 1.2] as const;
const movement: MovementOptions = {
  bounds: { shape: 'sphere', center: readonlyVector, radius: 2 },
  speed: [0.5, 1.5] as const,
  distance: 0.75,
  turnAngle: [20, 90],
  stop: { probability: 0.25, duration: 0 },
  seed: 0,
};
const member: LightSpriteMemberOptions = { position: readonlyVector, light: lightOptions, flicker: { steadyDuration }, movement };
const group: LightSpriteGroup = createLightSpriteGroup(gl, shared);
const added: LightSpriteSnapshot = group.add(member);
const resolvedMovement: Readonly<ResolvedMovement> | null = added.movement;
if (resolvedMovement) sprite.setMovement(resolvedMovement);
sprite.setMovement({ speed: 1, turnAngle: 0, stop: { duration: [0.1, 0.5] as const } });
sprite.setMovement({ distance: [0.5, 1.5], stop: { probability: 1 } });
// @ts-expect-error Movement activation at creation requires bounds.
group.add({ movement: { speed: 0.5 } });
// @ts-expect-error Movement ranges require both bounds.
sprite.setMovement({ speed: [1] });
// @ts-expect-error Stop probability is a scalar.
sprite.setMovement({ stop: { probability: [0, 1] } });
// @ts-expect-error Movement uses a nested stop configuration.
sprite.setMovement({ stopProbability: 0.5 });
const depth: Range = [0.2, 0.5];
sprite.setFlicker({ depth, dimDuration: 0.04, recoveryDuration: [0.1, 0.2], steadyDuration: added.flicker.steadyDuration,
  burst: { probability: 0.25, count: [3, 5], interval: 0.02 } });
sprite.setFlicker({ steadyDuration: 0.75, burst: { count: 3 } });
const timing: TransitionOptions = { transition: 0.3 };
const influence: MovementInfluence = { point: readonlyVector, strength: -0.75, radius: 4 };
added.setMovement({ influence }, timing);
added.setInfluencePoint(readonlyVector);
sprite.setMovement({ influence: { point: readonlyVector, strength: 1 } });
added.setMovement({ influence: null });
// @ts-expect-error The signed strength is required.
added.setMovement({ influence: { point: readonlyVector } });
// @ts-expect-error A world point needs all three coordinates.
added.setInfluencePoint([1, 2]);
added.setMovement({ speed: [1, 3] }, timing);
added.setFlicker({ depth: 0.7 }, { transition: 0.15 });
sprite.setMovement(false, timing);
sprite.setFlicker(false, { transition: 0 });
// @ts-expect-error The duration is a single number of seconds.
sprite.setFlicker(true, { transition: [0.2, 0.3] });
// @ts-expect-error Transition options belong to the setter, not the movement configuration.
added.setMovement({ transition: 0.2 });
sprite.setFlicker(added.flicker);
// @ts-expect-error Flicker speed was replaced with independent durations.
sprite.setFlicker({ speed: 4 });
// @ts-expect-error A range requires both bounds.
group.add({ flicker: { depth: [0.5] } });
// @ts-expect-error Burst probability is a scalar.
sprite.setFlicker({ burst: { probability: [0, 1] } });
for (const source of group) gl.uniform3fv(null, source.light.color);
// @ts-expect-error Models belong to the group.
group.add({ models: [] });
added.dispose();
group.dispose();

// Existing structural controllers need not supply mutable snapshot arrays.
declare const controllerMethods: Omit<LightSprite, 'position' | 'light'>;
const structuralSprite: LightSprite = {
  ...controllerMethods,
  position: readonlyVector,
  light: structuralLight,
};

// These uses also keep the fixture valid with noUnusedLocals enabled by a consumer.
void [materialContract, spriteContract, lightContract, mutableVector, structuralSprite];

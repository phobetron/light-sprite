import { createLightSprite, type PositionSource } from 'light-sprite';

const host = globalThis as typeof globalThis & {
  gl: WebGL2RenderingContext;
  geometry: PositionSource;
  sprite?: ReturnType<typeof createLightSprite>;
};
host.sprite = createLightSprite(host.gl, {
  models: [{ geometry: host.geometry }],
  movement: { bounds: { shape: 'sphere', center: [0, 0, 0], radius: 5 } },
});

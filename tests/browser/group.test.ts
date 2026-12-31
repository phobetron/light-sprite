import type { MovementOptions } from '../../src/index';
import { test } from '../support/browser-fixture';

test('group draws opaque markers before additive glows and restores host state', async ({ gpuPage }) => {
  await gpuPage.evaluate(async () => {
    const gpuURL = '/support/gpu.js', effectsURL = '/support/effects.js';
    const support = await import(gpuURL) as typeof import('../support/browser/gpu');
    const { createEffectsHarness } = await import(effectsURL) as typeof import('../support/browser/effects');
    const check: typeof support.check = support.check;
    const { equal } = support;
    const gpu = await createEffectsHarness();
    const { gl, lib, vp, pixel, reset, program, vao } = gpu;
    const group = lib.createLightSpriteGroup(gl, { marker: 'cube' });
    const arrays = gl.drawArraysInstanced.bind(gl), elements = gl.drawElementsInstanced.bind(gl);
    const batches: number[] = [];
    gl.drawArraysInstanced = (...args) => { batches.push(args[3]); arrays(...args); };
    gl.drawElementsInstanced = (...args) => { batches.push(args[4]); elements(...args); };
    try {
      group.add({ position: [-0.4, 0, 0.1], light: { color: [1, 0, 0] }, glow: { radius: 0.42 } });
      group.add({ position: [-0.19, 0, 0.5], light: { color: [0, 0, 1] }, glow: { radius: 0.14 } });
      group.add({ position: [0.55, 0, 0.1], light: { color: [0, 1, 0] } });

      const host = program(`#version 300 es
        precision highp float; out vec4 color; void main() { color = vec4(1); }`);
      reset();
      gl.useProgram(host);
      gl.bindVertexArray(vao);
      gpu.buffer(new Float32Array([0, 0, 0]));
      gl.depthFunc(gl.GREATER);
      gl.depthMask(false);
      gl.colorMask(false, true, false, false);
      gl.blendEquationSeparate(gl.FUNC_REVERSE_SUBTRACT, gl.FUNC_SUBTRACT);
      gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ZERO);
      const caps = [gl.BLEND, gl.CULL_FACE, gl.RASTERIZER_DISCARD, gl.DEPTH_TEST];
      caps.slice(0, 3).forEach(cap => gl.enable(cap));
      const enabled = caps.map(cap => gl.isEnabled(cap));
      const keys = [gl.CURRENT_PROGRAM, gl.VERTEX_ARRAY_BINDING, gl.ARRAY_BUFFER_BINDING,
        gl.DEPTH_FUNC, gl.DEPTH_WRITEMASK, gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB,
        gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA, gl.BLEND_EQUATION_RGB, gl.BLEND_EQUATION_ALPHA];
      const previous = keys.map(key => gl.getParameter(key));

      group.render({ viewProjection: vp });
      equal(batches, [3, 32], 'One opaque batch precedes sixteen slices for each enabled glow');
      check(keys.every((key, index) => gl.getParameter(key) === previous[index]), 'Group preserves host bindings, blending and depth state');
      equal(caps.map(cap => gl.isEnabled(cap)), enabled, 'Group restores host enable flags');
      equal([...gl.getParameter(gl.COLOR_WRITEMASK)], [false, true, false, false], 'Group restores the host color mask');
      equal(pixel(58), [255, 0, 0, 255], 'The first marker uses its own color');
      equal(pixel(149), [0, 255, 0, 255], 'The marker without a halo still draws independently');
      const overlap = pixel(78);
      check(overlap[0] > 10 && overlap[2] === 255, 'A forward red halo blends over the rear blue marker');
      const halo = pixel(45);
      check(halo[0] > 10 && halo[3] === 64, 'Glow adds color outside the opaque mesh and preserves alpha');
      check(gl.getError() === gl.NO_ERROR, 'Grouped rendering has no WebGL errors');
    } finally {
      gl.drawArraysInstanced = arrays;
      gl.drawElementsInstanced = elements;
      group.dispose();
      gpu.dispose();
    }
  });
});

test('group reuses GPU resources as members are added, removed and disposed', async ({ gpuPage }) => {
  await gpuPage.evaluate(async () => {
    const gpuURL = '/support/gpu.js';
    const support = await import(gpuURL) as typeof import('../support/browser/gpu');
    const check: typeof support.check = support.check;
    const { createGpu, lib, equal, throws } = support;
    const gpu = createGpu();
    const { gl, pixel } = gpu;
    const marker = { positions: new Float32Array([-0.04, -0.04, 0, 0.04, -0.04, 0, 0, 0.04, 0]) };
    const createProgram = gl.createProgram.bind(gl), createVao = gl.createVertexArray.bind(gl);
    const draw = gl.drawArraysInstanced.bind(gl);
    let programs = 0, vaos = 0;
    const batches: number[] = [];
    gl.createProgram = () => { programs++; return createProgram(); };
    gl.createVertexArray = () => { vaos++; return createVao(); };
    gl.drawArraysInstanced = (...args) => { batches.push(args[3]); draw(...args); };
    const group = lib.createLightSpriteGroup(gl, { marker });
    try {
      const camera = { viewProjection: lib.identityMatrix() };
      const center = group.add({ light: { color: [1, 0, 0] }, glow: true });
      group.render(camera);
      const warmed = [programs, vaos];

      const count = 1024;
      for (let i = 0; i < count; i++) group.add({ position: [2, 0, 0], glow: true });
      const sibling = group.add({ position: [0.5, 0, 0], light: { color: [0, 1, 0] }, glow: true });
      equal(group.size, count + 2, 'The group accepts more than a thousand members');
      const members = [...group];
      check(members[0] === center && members.at(-1) === sibling, 'Iteration exposes the added controllers in order');
      group.render(camera);
      equal(batches, [1, 16, count + 2, (count + 2) * 16], 'Growth preserves a single batch for each pass');
      equal([programs, vaos], warmed, 'Adding more markers reuses the warmed shader and vertex arrays');

      center.dispose();
      center.dispose();
      equal(group.size, count + 1, 'Member disposal removes only that member');
      check(![...group].includes(center), 'Removed members are absent from iteration');
      throws(() => center.setPosition([1, 0, 0]), 'Removed members reject mutations');
      sibling.setPosition([0, 0, 0]);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      group.render(camera);
      equal(batches.slice(-2), [count + 1, (count + 1) * 16], 'Both batches exclude the removed member');
      equal(pixel(), [0, 255, 0, 255], 'Sibling position and color remain live after a removal');

      for (const member of group) member.dispose();
      group.render(camera);
      equal(batches.length, 6, 'An empty group submits no stale instances');
      const last = group.add();
      group.render(camera);
      equal(batches.slice(6), [1], 'A new marker can reuse the empty group without stale glows');
      const consumerBuffer = gpu.buffer(new Float32Array([1, 2, 3]));
      group.dispose();
      group.dispose();
      equal(group.size, 0, 'Group disposal clears all members');
      throws(() => last.render(camera), 'Group disposal invalidates surviving handles');
      throws(() => group.add(), 'Disposed groups reject new members');
      check(gl.isBuffer(consumerBuffer), 'Consumer buffers survive group disposal');
      check(gl.getError() === gl.NO_ERROR, 'Group resizing and disposal have no WebGL errors');
    } finally {
      gl.createProgram = createProgram;
      gl.createVertexArray = createVao;
      gl.drawArraysInstanced = draw;
      group.dispose();
      gpu.dispose();
    }
  });
});

test('group shares model reads and rejects geometry changes that intersect any member', async ({ gpuPage }) => {
  await gpuPage.evaluate(async () => {
    const gpuURL = '/support/gpu.js';
    const support = await import(gpuURL) as typeof import('../support/browser/gpu');
    const check: typeof support.check = support.check;
    const { createGpu, lib, equal, throws } = support;
    const gpu = createGpu();
    const { gl } = gpu;
    const sheet = (x: number) => new Float32Array([x, -2, -2, x, 2, -2, x, 0, 2]);
    const geometry = gpu.buffer(sheet(1));
    const matrix = lib.identityMatrix();
    let matrixReads = 0, geometryReads = 0;
    const read = gl.getBufferSubData.bind(gl);
    gl.getBufferSubData = (...args) => { geometryReads++; read(...args); };
    const group = lib.createLightSpriteGroup(gl, {
      models: [{ geometry: { buffer: geometry }, worldMatrix: () => { matrixReads++; return matrix; } }],
    });
    try {
      const movement: MovementOptions = { bounds: { shape: 'sphere', center: [0, 0, 0], radius: 2 }, seed: 31, speed: 0.25 };
      const first = group.add({ movement, flicker: true });
      const second = group.add({ position: [-0.75, 0, 0], movement });
      equal(geometryReads, 1, 'Both moving members share one GPU geometry snapshot');
      matrixReads = 0;
      group.update(0.125);
      equal(matrixReads, 1, 'One group update samples the model transform once');
      equal(geometryReads, 1, 'Steady group updates avoid GPU geometry readback');
      check(first.position.some(value => value !== 0), 'The group clock advances the first member');
      check(second.position.some((value, axis) => value !== [-0.75, 0, 0][axis]), 'The same clock advances the second member');

      const before = [first.position, first.brightness, second.position];
      matrix[12] = second.position[0] - 1;
      throws(() => group.update(0.125), 'A transform intersecting the last member rejects the frame');
      equal([first.position, first.brightness, second.position], before, 'Rejected frames preserve movement and flicker');
      second.setMovement(false);
      group.update(0.125);
      throws(() => second.setMovement(true), 'Resuming a paused member checks the latest shared field');
      check(!second.isMoving, 'Failed resume keeps the member paused');
      matrix[12] = 0;
      second.setMovement(true);
      group.update(0.125);
      check(second.isMoving, 'After clearing the obstacle the member can resume');

      const initialBounds = group.getModelBounds();
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, sheet(second.position[0]));
      throws(() => group.refreshBounds(), 'A candidate that intersects only the second member is rejected');
      equal(group.getModelBounds(), initialBounds, 'Rejected refresh preserves the group bounds');
      equal(first.getModelBounds(), initialBounds, 'Rejected refresh preserves earlier members’ bounds');
      second.dispose();
      group.refreshBounds();
      check(group.getModelBounds()[0].min[0] < -0.5, 'Removing the intersecting member permits refresh');
      equal(first.getModelBounds(), group.getModelBounds(), 'Surviving handles see the refreshed shared bounds');
      equal(geometryReads, 3, 'Each explicit refresh reads model geometry once');
    } finally {
      gl.getBufferSubData = read;
      group.dispose();
      gpu.dispose();
    }
  });
});

test('group rebuilds its batches after context restoration and preserves member state', async ({ gpuPage }) => {
  await gpuPage.evaluate(async () => {
    const gpuURL = '/support/gpu.js', effectsURL = '/support/effects.js';
    const support = await import(gpuURL) as typeof import('../support/browser/gpu');
    const { createEffectsHarness } = await import(effectsURL) as typeof import('../support/browser/effects');
    const check: typeof support.check = support.check;
    const { equal, restoreContext } = support;
    const gpu = await createEffectsHarness();
    const { gl, canvas, lib, vp, reset, pixel } = gpu;
    const group = lib.createLightSpriteGroup(gl);
    try {
      const source = group.add({ glow: true, flicker: { depth: 0.8, speed: 2, seed: 17 } });
      const sibling = group.add({ position: [0.5, 0, 0], light: { color: [0, 1, 0] } });
      const camera = { viewProjection: vp };
      const render = () => {
        reset();
        group.render(camera);
        return { center: pixel(), halo: pixel(106), sibling: pixel(144) };
      };
      group.update(0.625);
      const brightness = source.brightness;
      const before = render();
      check(brightness < 1 && before.halo[0] > 10, 'The fixture renders a flickering marker and halo');
      await restoreContext(canvas, gl, () => group.render(camera));
      equal(source.brightness, brightness, 'Context restoration keeps the member’s caller-clock phase');
      equal(render(), before, 'Restored group renders the same member pixels');

      sibling.dispose();
      reset();
      source.render(camera);
      equal(pixel(), before.center, 'An individual member can render after shared resources recover');
      equal(pixel(144), [0, 0, 0, 64], 'An individual draw does not render its former sibling');
      check(gl.getError() === gl.NO_ERROR, 'Restored group and member draws have no WebGL errors');
    } finally {
      group.dispose();
      gpu.dispose();
    }
  });
});

test('default seeds diverge and explicit seeds reproduce independent standalone controllers', async ({ gpuPage }) => {
  await gpuPage.evaluate(async () => {
    const url = '/support/gpu.js';
    const support = await import(url) as typeof import('../support/browser/gpu');
    const check: typeof support.check = support.check;
    const { createGpu, lib, equal, throws } = support;
    const gpu = createGpu();
    const group = lib.createLightSpriteGroup(gpu.gl);
    try {
      const movement: MovementOptions = { bounds: { shape: 'sphere', center: [0, 0, 0], radius: 5 } };
      const a = group.add({ movement, flicker: true });
      throws(() => group.add({ movement, position: [8, 0, 0] }), 'An invalid start is rejected');
      const b = group.add();
      b.setMovement(movement);
      b.setFlicker(true);
      equal([a.movement?.seed, a.flicker.seed, b.movement?.seed, b.flicker.seed], [1, 1, 2, 2], 'Seeds follow successful additions');
      const options = { movement: { ...movement, seed: 0 }, flicker: { seed: 0, speed: 10, steadyDuration: [0.4, 1.2] as const } };
      const replay = group.add(options);
      const standalone = gpu.sprite(options);
      for (let frame = 0; frame < 300; frame++) {
        group.update(1 / 60);
        standalone.update(1 / 60);
        equal(replay.light, standalone.light, 'Group movement and flicker match a standalone light');
        if (frame === 45) {
          check(a.brightness !== b.brightness && a.position.some((v, i) => v !== b.position[i]), 'Default movement and flicker diverge');
          a.dispose();
          b.setMovement(false);
          b.setFlicker(false);
          b.setLight({ intensity: 0 });
        }
      }
      equal(group.size, 2, 'Removing a sibling leaves the replay running');
      equal(b.light.intensity, 0, 'Individual light settings remain independent');
    } finally {
      group.dispose();
      gpu.dispose();
    }
  });
});

test('members illuminate the same receiver and reuse one cubemap across different shadow positions', async ({ gpuPage }) => {
  await gpuPage.evaluate(async () => {
    const url = '/support/shadows.js', gpuURL = '/support/gpu.js';
    const { createShadowProbe } = await import(url) as typeof import('../support/browser/shadows');
    const support = await import(gpuURL) as typeof import('../support/browser/gpu');
    const check: typeof support.check = support.check;
    const { equal } = support;
    const gpu = createShadowProbe();
    const { gl, lib, box, program, bindCount, pixel } = gpu;
    const caster = lib.translationMatrix([0, 0, 0.5]);
    const group = lib.createLightSpriteGroup(gl, {
      models: [{ geometry: box(), worldMatrix: caster }],
      shadows: { textureUnit: 0, resolution: 128 },
    });
    try {
      const red = group.add({ position: [0, 0, 1], light: { color: [1, 0, 0] } });
      const blue = group.add({ position: [1, 0, 1], light: { color: [0, 0, 1] } });
      const shader = program(group.lightingGLSL);
      gl.useProgram(shader);
      gl.uniform3f(gl.getUniformLocation(shader, 'probeNormal'), 0, 0, 1);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      const draw = () => {
        gl.clear(gl.COLOR_BUFFER_BIT);
        for (const light of group) {
          light.bindLighting(shader, { ambient: 0 });
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        return pixel();
      };
      check(bindCount(red, shader) > 0, 'First light draws the caster');
      const texture = gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP);
      check(texture && bindCount(red, shader) === 0, 'Repeated binds at one position reuse its shadow');
      check(bindCount(blue, shader) > 0, 'A different light redraws the caster');
      check(gl.getParameter(gl.TEXTURE_BINDING_CUBE_MAP) === texture, 'Both members reuse the same shadow texture');
      const blocked = draw();
      check(blocked[0] === 0 && blocked[2] > 30, 'Only the red light is occluded');
      caster[12] = -2;
      const lit = draw();
      check(lit[0] > 100 && lit[2] === blocked[2], 'Both lights contribute after moving the caster');
      red.dispose();
      equal(draw(), blocked, 'Removing red preserves the blue contribution');
      check(gl.getError() === gl.NO_ERROR, 'Grouped shadow draws have no WebGL errors');
    } finally {
      group.dispose();
      gpu.dispose();
    }
  });
});

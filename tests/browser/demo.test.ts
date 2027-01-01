import assert from 'node:assert/strict';
import type { Locator } from 'playwright/test';
import { expect, test } from '../support/browser-fixture';
import { readScene, setRange } from '../support/demo';

async function expectFieldError(input: Locator, message: RegExp): Promise<void> {
  const row = input.page().locator('[data-field-row]').filter({ has: input });
  const error = row.locator('.field-error').filter({ hasText: message });
  await expect(error).toBeVisible();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  const id = await error.getAttribute('id');
  assert.ok(id && (await input.getAttribute('aria-describedby'))?.split(/\s+/).includes(id));
  await expect(input).toHaveAccessibleDescription(message);
}

test('Demo illumination and shadow controls change pixels while preserving the marker', async ({ demoPage: page }) => {
  assert.equal(await page.title(), 'Light Sprite — a point of light');
  const lit = await readScene(page);
  assert.equal(lit.error, 0, 'Host rendering is free of WebGL errors');
  assert.ok(lit.red > 500, 'A vibrant red consumer cylinder is rendered');
  assert.ok(lit.white > 4, 'The small white sphere is visible');
  await page.getByLabel('Shadows', { exact: true }).uncheck();
  const withoutShadows = await readScene(page);
  assert.ok(withoutShadows.luminance > lit.luminance * 1.005, 'Cylinder shadows measurably reduce illumination on consumer surfaces');
  assert.equal(withoutShadows.white, lit.white, 'Shadow comparison leaves the marker unchanged');
  await page.getByLabel('Shadows', { exact: true }).check();
  await page.getByLabel('Marker light', { exact: true }).uncheck();
  const unlit = await readScene(page);
  assert.ok(lit.luminance > unlit.luminance * 1.15, 'The source measurably illuminates consumer surfaces');
  assert.ok(unlit.white > 4, 'Disabling illumination leaves the marker visible');
  await page.getByLabel('Marker light', { exact: true }).check();
});

test('Mouse orbit and reset restore the original scene', async ({ demoPage: page }) => {
  const canvas = page.locator('#scene');
  const lit = await readScene(page);
  const box = await canvas.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 130, box.y + box.height / 2 - 35, { steps: 8 });
  await page.mouse.up();
  const orbited = await readScene(page);
  assert.notEqual(orbited.checksum, lit.checksum, 'Mouse dragging rotates the view');
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();

  assert.equal((await readScene(page)).checksum, lit.checksum, 'Reset restores the original view');
});

test('Keyboard arrows orbit the focused canvas', async ({ demoPage: page }) => {
  const canvas = page.locator('#scene');
  const lit = await readScene(page);
  await canvas.focus();
  await page.keyboard.press('ArrowRight');
  assert.notEqual((await readScene(page)).checksum, lit.checksum, 'Keyboard orbit works');
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
});

test('Touch dragging orbits the scene', async ({ demoPage: page }) => {
  const canvas = page.locator('#scene');
  const lit = await readScene(page);
  const box = await canvas.boundingBox();
  assert.ok(box);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const touch = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touch.x - 100, y: touch.y + 25 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.notEqual((await readScene(page)).checksum, lit.checksum, 'A real touch drag rotates the view');
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp.detach();
  await page.getByRole('button', { name: 'Reset view', exact: true }).click();
});

test('Pointer attraction and repulsion move the rendered marker in opposite directions', async ({ demoPage: page }) => {
  const canvas = page.locator('#scene');
  const movement = page.getByLabel('Movement', { exact: true });
  const target = page.locator('#pointer-target');
  await page.getByLabel('Marker light', { exact: true }).uncheck();
  await page.getByText('Pointer influence', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
  await expect(page.getByLabel('Strength (%)', { exact: true })).toHaveValue('100');
  await expect(page.getByLabel('Radius (m)', { exact: true })).toHaveValue('');

  const markerY = () => canvas.evaluate(async element => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error('Scene canvas is unavailable');
    const gl = element.getContext('webgl2');
    if (!gl) throw new Error('WebGL 2 is unavailable');
    window.dispatchEvent(new Event('resize'));
    await new Promise(resolve => requestAnimationFrame(resolve));
    const { width, height } = element;
    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let total = 0;
    let count = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] > 245 && pixels[i + 1] > 245 && pixels[i + 2] > 245) {
        total += Math.floor(i / (width * 4));
        count++;
      }
    }
    if (!count) throw new Error('The rendered marker is unavailable');
    return total / (count * height);
  });
  const start = await markerY();
  for (const mode of ['Attract', 'Repel']) {
    await page.getByRole('radio', { name: mode, exact: true }).check();
    const box = await canvas.boundingBox();
    assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.2);
    await expect(target).toBeHidden();
    assert.equal(await markerY(), start, 'The pointer never resumes paused movement');
    // Toggle the keyboard-accessible control while retaining the real mouse's scene position.
    await movement.press('Space');
    await expect(target).toBeVisible();
    await expect(target).toHaveAttribute('data-mode', mode.toLowerCase());
    await expect.poll(async () => {
      const offset = (await markerY()) - start;
      return mode === 'Attract' ? offset : -offset;
    }).toBeGreaterThan(0.015);
    await movement.press('Space');
    await expect(target).toBeHidden();
    await page.getByRole('button', { name: 'Reset marker', exact: true }).click();
    assert.equal(await markerY(), start);
  }
});

test('The pointer guide follows mouse hover and clears during orbit, touch, exit, blur, and Off', async ({ demoPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByText('Pointer influence', { exact: true }).click();
  const canvas = page.locator('#scene');
  const target = page.locator('#pointer-target');
  const mode = page.getByRole('radio', { name: 'Attract', exact: true });
  const radius = page.getByLabel('Radius (m)', { exact: true });
  await radius.fill('0');
  await expectFieldError(radius, /Enter a positive radius/);
  await radius.fill('4');
  await expect(radius).not.toHaveAttribute('aria-invalid', 'true');
  await expect(radius).toHaveAccessibleDescription('Leave blank for unlimited range.');
  await mode.check();
  await page.getByLabel('Shadows', { exact: true }).uncheck();
  await page.getByLabel('Movement', { exact: true }).check();
  await radius.fill('1e40');
  await expectFieldError(radius, /Enter a positive radius/);
  const box = await canvas.boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height < 844);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await expect(target, 'An invalid edit preserves the last valid influence').toBeVisible();
  await page.mouse.move(x + 25, y + 15);
  await expect.poll(async () => {
    const position = await target.boundingBox();
    return position && Math.abs(position.x + position.width / 2 - x - 25) < 1 &&
      Math.abs(position.y + position.height / 2 - y - 15) < 1;
  }).toBe(true);
  await page.mouse.down();
  await expect(target).toBeHidden();
  await page.mouse.move(x - 45, y + 20);
  await page.mouse.up();
  await expect(target).toBeVisible();
  await page.mouse.move(1, y);
  await expect(target, 'The left edge is part of the full-width canvas').toBeVisible();
  await page.mouse.move(x, box.y + box.height + 5);
  await expect(target).toBeHidden();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 20, y }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(target).toBeHidden();
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp.detach();

  await page.mouse.move(x, y);
  await expect(target).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(target).toBeHidden();
  await page.mouse.move(x + 5, y);
  await expect(target).toBeVisible();
  await page.getByRole('radio', { name: 'Off', exact: true }).press('Space');
  await expect(target).toBeHidden();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});

test('Demo rendering recovers after context loss', async ({ demoPage: page }) => {
  await page.getByRole('button', { name: 'Add sprite' }).click();
  const lit = await readScene(page);
  await page.evaluate(async () => {
    const target = document.querySelector<HTMLCanvasElement>('#scene');
    if (!target) throw new Error('Scene canvas is unavailable');
      const gl = target.getContext('webgl2');
      if (!gl) throw new Error('WebGL 2 is unavailable');
    const extension = gl.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('Context loss test extension is unavailable');
    const waitForEvent = (name: string) => new Promise<void>((done, reject) => {
      const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${name}`)), 5000);
      target.addEventListener(name, () => { clearTimeout(timeout); done(); }, { once: true });
    });
    const lost = waitForEvent('webglcontextlost');
    extension.loseContext();
    await lost;
    await new Promise<void>(done => setTimeout(done, 100));
    const restored = waitForEvent('webglcontextrestored');
    extension.restoreContext();
    await restored;
  });
  await page.waitForFunction(() => document.querySelector('#status')?.textContent === '');
  assert.equal(await page.locator('#sprite-count').textContent(), '2 sprites');
  assert.equal((await readScene(page)).checksum, lit.checksum, 'Host, sprites and combined lighting recover after context loss');
});

test('Movement, glow, and flicker controls update rendering and schedule frames', async ({ demoPage: page }) => {
  const lit = await readScene(page);
  await page.getByLabel('Glow', { exact: true }).uncheck();
  const noGlow = await readScene(page);
  assert.ok(noGlow.luminance < lit.luminance, 'Glow toggle removes halo light from the image');
  await page.getByLabel('Glow', { exact: true }).check();
  const movementSettings = page.getByText('Movement settings', { exact: true });
  await movementSettings.click();
  const movement = page.getByLabel('Movement', { exact: true });
  await movement.check();
  await page.getByLabel('Target speed (m/s) maximum', { exact: true }).fill('');
  await page.getByLabel('Target speed (m/s) minimum or fixed', { exact: true }).fill('2');
  await page.getByLabel('Stop chance (%)', { exact: true }).fill('0');
  const beforeMovement = await readScene(page);
  await expect.poll(async () => (await readScene(page)).checksum, {
    message: 'The host schedules movement frames and updates illumination',
  }).not.toBe(beforeMovement.checksum);
  await movement.uncheck();
  await movementSettings.click();
  await page.getByRole('button', { name: 'Reset marker', exact: true }).click();
  assert.equal((await readScene(page)).checksum, lit.checksum, 'Pausing and resetting the marker restores the initial scene');
  await page.getByText('Effect settings', { exact: true }).click();
  await setRange(page, 'Glow radius (cm)', '50');
  assert.ok((await readScene(page)).luminance > lit.luminance, 'Glow radius control changes the rendered halo');
  await setRange(page, 'Glow radius (cm)', '25');
  const flickerSettings = page.getByText('Flicker settings', { exact: true });
  await flickerSettings.click();
  await page.getByLabel('Flicker', { exact: true }).check();
  await page.getByLabel('Depth (%) maximum', { exact: true }).fill('');
  await page.getByLabel('Depth (%) minimum or fixed', { exact: true }).fill('80');
  await page.getByLabel('Dim time (s) maximum', { exact: true }).fill('');
  await page.getByLabel('Dim time (s) minimum or fixed', { exact: true }).fill('0.4');
  await page.getByLabel('Recovery time (s) maximum', { exact: true }).fill('');
  await page.getByLabel('Recovery time (s) minimum or fixed', { exact: true }).fill('0.4');
  await page.getByLabel('Steady time (s) maximum', { exact: true }).fill('');
  await page.getByLabel('Steady time (s) minimum or fixed', { exact: true }).fill('0');
  await page.getByLabel('Burst chance (%)', { exact: true }).fill('0');
  await page.getByLabel('Seed', { exact: true }).fill('0');
  await flickerSettings.click();
  const animated = await readScene(page);
  let varied = false;
  for (let sample = 0; sample < 12; sample++) {
    await page.waitForTimeout(100);
    if ((await readScene(page)).checksum !== animated.checksum) { varied = true; break; }
  }
  assert.ok(varied, 'The host schedules continuing frames for flicker');
  await page.getByLabel('Flicker', { exact: true }).uncheck();
  assert.equal((await readScene(page)).checksum, lit.checksum, 'Disabling flicker restores steady lighting, marker, and halo');
});

test('Holding a keyboard stimulus changes the rendered light and release restores paused sprites', async ({ demoPage: page }) => {
  const hold = page.getByRole('button', { name: 'Hold to react' });
  const status = page.locator('#stimulus-status');
  await page.getByRole('button', { name: 'Add sprite' }).click();
  await setRange(page, 'Movement transition (s)', '0');
  await setRange(page, 'Flicker transition (s)', '0.65');
  assert.equal(await page.locator('#movement-transition-value').textContent(), '0.00 s');
  assert.equal(await page.locator('#flicker-transition-value').textContent(), '0.65 s');
  const before = await readScene(page);

  await hold.focus();
  await page.keyboard.down('Space');
  await expect(status).toHaveText('Stimulus active');
  await expect.poll(async () => (await readScene(page)).luminance, {
    intervals: [125, 175, 225],
    message: 'A held stimulus dims the rendered lights',
  }).toBeLessThan(before.luminance * 0.94);
  await expect(page.getByLabel('Flicker', { exact: true })).not.toBeChecked();
  await expect(page.getByLabel('Movement', { exact: true })).not.toBeChecked();

  await page.keyboard.up('Space');
  await expect(status).toHaveText('Stimulus idle');
  await expect.poll(async () => (await readScene(page)).checksum, {
    message: 'Flicker ramps out and both paused markers remain at their original positions',
  }).toBe(before.checksum);
});

test('A stimulus interrupts a long steady flicker interval and restores it on release', async ({ demoPage: page }) => {
  const hold = page.getByRole('button', { name: 'Hold to react' });
  const flicker = page.getByLabel('Flicker', { exact: true });
  const settings = page.getByText('Flicker settings', { exact: true });
  const before = await readScene(page);
  await settings.click();
  await flicker.check();
  await page.getByLabel('Steady time (s) maximum', { exact: true }).fill('');
  await page.getByLabel('Steady time (s) minimum or fixed', { exact: true }).fill('30');
  await page.getByLabel('Seed', { exact: true }).fill('0');
  await settings.click();
  await setRange(page, 'Flicker transition (s)', '0.2');
  assert.equal((await readScene(page)).checksum, before.checksum);

  await hold.focus();
  await page.keyboard.down('Enter');
  await expect.poll(async () => (await readScene(page)).luminance, {
    intervals: [125, 175, 225],
    message: 'A new dip begins without waiting for the configured steady interval to end',
  }).toBeLessThan(before.luminance * 0.94);
  await page.keyboard.up('Enter');
  await expect.poll(async () => (await readScene(page)).checksum).toBe(before.checksum);
  await expect(flicker).toBeChecked();
});

test('Mouse and touch stimuli release outside the control and when cancelled', async ({ demoPage: page }) => {
  const hold = page.getByRole('button', { name: 'Hold to react' });
  const status = page.locator('#stimulus-status');
  await setRange(page, 'Flicker transition (s)', '0');
  await hold.scrollIntoViewIfNeeded();
  const box = await hold.boundingBox();
  assert.ok(box);
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await expect(status).toHaveText('Stimulus active');
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await expect(status).toHaveText('Stimulus idle');

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  await expect(status).toHaveText('Stimulus active');
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await expect(status).toHaveText('Stimulus idle');
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cdp.detach();

  await hold.focus();
  await page.keyboard.down('Enter');
  await expect(status).toHaveText('Stimulus active');
  await page.locator('#scene').focus();
  await expect(status).toHaveText('Stimulus idle');
  await page.keyboard.up('Enter');
});

test('The scene redraws at a narrow viewport', async ({ demoPage: page }) => {
  const lit = await readScene(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await readScene(page);
  assert.ok(narrow.width > 0 && narrow.width < lit.width && narrow.white > 0, 'Responsive canvas redraws at a narrow viewport');
  for (const [summary, toggle, seedLabel] of [
    ['Flicker settings', 'Flicker', 'Seed'],
    ['Movement settings', 'Movement', 'Movement seed'],
  ]) {
    const settings = page.getByText(summary, { exact: true });
    await settings.click();
    await page.getByLabel(toggle, { exact: true }).check();
    const seed = page.getByLabel(seedLabel, { exact: true });
    await seed.click();
    await expect(seed).toBeFocused();
    const preview = await page.locator('#scene').boundingBox();
    const field = await seed.boundingBox();
    assert.ok(preview && field && preview.y >= 0 && preview.y + preview.height < field.y && field.y + field.height <= 844);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.getByLabel(toggle, { exact: true }).uncheck();
    await settings.click();
  }
});

test('Flicker settings accept fixed values, increasing ranges, and an explicit seed', async ({ demoPage: page }) => {
  await page.getByText('Flicker settings', { exact: true }).click();
  const flicker = page.getByLabel('Flicker', { exact: true });
  const minimum = page.getByLabel('Steady time (s) minimum or fixed', { exact: true });
  const maximum = page.getByLabel('Steady time (s) maximum', { exact: true });
  const dimMax = page.getByLabel('Dim time (s) maximum', { exact: true });
  const recoveryMax = page.getByLabel('Recovery time (s) maximum', { exact: true });
  const errors = page.locator('#flicker-settings .field-error');
  assert.ok(await minimum.isDisabled());
  await flicker.check();
  assert.equal(await minimum.inputValue(), '0.8');
  assert.equal(await maximum.inputValue(), '3');
  await maximum.fill('0.8');
  await expectFieldError(maximum, /maximum greater than the minimum/);
  await maximum.fill('');
  await minimum.fill('0');
  await expect(errors).toHaveCount(0);

  await dimMax.fill('');
  const dim = page.getByLabel('Dim time (s) minimum or fixed', { exact: true });
  await dim.fill('0');
  await expect(errors).toHaveCount(0);
  await recoveryMax.fill('');
  const recovery = page.getByLabel('Recovery time (s) minimum or fixed', { exact: true });
  await recovery.fill('0');
  await expectFieldError(dim, /Enter a positive dim time or set a positive recovery time/);
  await expectFieldError(recovery, /Enter a positive recovery time or set a positive dim time/);
  await recovery.fill('0.4');
  await expect(errors).toHaveCount(0);

  await minimum.fill('1e-50');
  await expectFieldError(minimum, /Enter zero or a larger time/);
  await minimum.fill('0');
  await maximum.fill('1');
  await page.getByLabel('Burst chance (%)', { exact: true }).fill('25');
  await page.getByLabel('Dips per burst maximum', { exact: true }).fill('');
  await page.getByLabel('Dips per burst minimum or fixed', { exact: true }).fill('3');
  await page.getByLabel('Burst gap (s) maximum', { exact: true }).fill('0.1');
  const seed = page.getByLabel('Seed', { exact: true });
  await seed.fill('0');
  await expect(errors).toHaveCount(0);
  await page.getByRole('button', { name: 'Add sprite' }).click();
  assert.equal((await readScene(page)).error, 0);
  await maximum.fill('0');
  await expectFieldError(maximum, /maximum greater than the minimum/);
  await flicker.uncheck();
  assert.ok(await minimum.isDisabled() && await seed.isDisabled());
  await expect(maximum).not.toHaveAttribute('aria-invalid', 'true');
  await expect(errors).toHaveCount(0);
  await expect(maximum).toHaveValue('0');
  assert.equal(await seed.inputValue(), '0');
  await flicker.check();
  await expectFieldError(maximum, /maximum greater than the minimum/);
  await maximum.fill('1');
  await expect(errors).toHaveCount(0);
});

test('Movement settings accept fixed values, increasing ranges, and an explicit seed', async ({ demoPage: page }) => {
  await page.getByText('Movement settings', { exact: true }).click();
  const movement = page.getByLabel('Movement', { exact: true });
  const minimum = page.getByLabel('Target speed (m/s) minimum or fixed', { exact: true });
  const maximum = page.getByLabel('Target speed (m/s) maximum', { exact: true });
  const distance = page.getByLabel('Destination spacing (m) minimum or fixed', { exact: true });
  const angle = page.getByLabel('Turn angle (°) maximum', { exact: true });
  const durationMin = page.getByLabel('Stop duration (s) minimum or fixed', { exact: true });
  const durationMax = page.getByLabel('Stop duration (s) maximum', { exact: true });
  const chance = page.getByLabel('Stop chance (%)', { exact: true });
  const seed = page.getByLabel('Movement seed', { exact: true });
  const errors = page.locator('#movement-settings .field-error');

  assert.ok(await minimum.isDisabled());
  await movement.check();
  assert.equal(await minimum.inputValue(), '0.45');
  assert.equal(await maximum.inputValue(), '0.8');
  assert.equal(await distance.inputValue(), '0.8');
  assert.equal(await angle.inputValue(), '110');
  assert.equal(await durationMin.inputValue(), '0.2');
  assert.equal(await durationMax.inputValue(), '0.8');
  assert.equal(await chance.inputValue(), '25');
  assert.equal(await seed.inputValue(), '');

  await maximum.fill('0.45');
  await expectFieldError(maximum, /maximum greater than the minimum/);
  await maximum.fill('');
  await expect(maximum).not.toHaveAttribute('aria-invalid', 'true');
  await minimum.fill('0');
  await expectFieldError(minimum, /positive value within the supported range/);
  await minimum.fill('1');
  await distance.fill('0');
  await expectFieldError(distance, /.+/);
  await distance.fill('1.2');
  await angle.fill('181');
  await expectFieldError(angle, /.+/);
  await durationMax.fill('');
  await durationMin.fill('0');
  await chance.fill('100');
  await seed.fill('4294967296');
  await expectFieldError(seed, /4294967295/);
  await expectFieldError(angle, /.+/);
  await angle.fill('180');
  await expect(angle).not.toHaveAttribute('aria-invalid', 'true');
  await expect(errors).toHaveCount(1);
  await seed.fill('0');
  await expect(seed).toHaveAccessibleDescription('Blank keeps existing seeds and gives new sprites random seeds.');
  await expect(errors).toHaveCount(0);

  await page.getByRole('button', { name: 'Add sprite' }).click();
  assert.equal((await readScene(page)).error, 0);
  await minimum.fill('');
  await expectFieldError(minimum, /.+/);
  await movement.uncheck();
  assert.ok(await minimum.isDisabled() && await seed.isDisabled());
  await expect(minimum).not.toHaveAttribute('aria-invalid', 'true');
  await expect(errors).toHaveCount(0);
  assert.equal(await seed.inputValue(), '0');
  await movement.check();
  await expectFieldError(minimum, /.+/);
  await minimum.fill('1');
  assert.equal(await maximum.inputValue(), '');
  await expect(errors).toHaveCount(0);
});

test('Adding and removing sprites changes the lit scene and supports an empty group', async ({ demoPage: page }) => {
  const add = page.getByRole('button', { name: 'Add sprite' });
  const remove = page.getByRole('button', { name: 'Remove sprite' });
  const count = page.locator('#sprite-count');
  const lighting = page.getByLabel('Marker light', { exact: true });
  const shadows = page.getByLabel('Shadows', { exact: true });
  const one = await readScene(page);
  assert.equal(await count.textContent(), '1 sprite');
  await add.click();
  const two = await readScene(page);
  assert.equal(await count.textContent(), '2 sprites');
  assert.ok(two.white > one.white && two.luminance > one.luminance * 1.1, 'Another marker and its light appear');
  await add.press('Enter');
  const three = await readScene(page);
  assert.equal(await count.textContent(), '3 sprites');
  assert.ok(three.white > two.white && three.luminance > two.luminance * 1.1, 'Further lights accumulate on the surfaces');
  assert.equal(three.error, 0);
  await shadows.uncheck();
  assert.ok((await readScene(page)).luminance > three.luminance, 'Shadows affect the combined lighting');
  await shadows.check();
  await lighting.uncheck();
  const dark = await readScene(page);
  assert.ok(dark.white > one.white && dark.luminance < one.luminance, 'All direct light can be disabled independently of markers');
  await lighting.check();
  await remove.click();
  assert.equal((await readScene(page)).checksum, two.checksum, 'Removing the last light restores the previous pair');
  await remove.click();
  assert.equal((await readScene(page)).checksum, one.checksum, 'The first light is preserved');
  await remove.click();
  assert.equal(await count.textContent(), '0 sprites');
  assert.ok(await remove.isDisabled());
  assert.ok(await page.getByRole('button', { name: 'Reset markers' }).isDisabled());
  assert.ok(await add.evaluate(button => button === document.activeElement));
  const empty = await readScene(page);
  assert.equal(empty.error, 0);
  assert.equal(empty.white, 0);
  assert.ok(empty.luminance > 0 && empty.luminance < dark.luminance, 'The ambient scene remains visible');
  await add.press('Space');
  assert.equal((await readScene(page)).checksum, one.checksum, 'Repopulating a paused group restores the initial scene');
});

test('Multiple sprites inherit controls, resize and reset to distinct positions', async ({ demoPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const add = page.getByRole('button', { name: 'Add sprite' });
  const glow = page.getByLabel('Glow', { exact: true });
  const movement = page.getByLabel('Movement', { exact: true });
  await glow.uncheck();
  await add.click();
  await add.click();
  const paused = await readScene(page);
  assert.equal(paused.error, 0);
  await glow.check();
  assert.ok((await readScene(page)).luminance > paused.luminance);
  await glow.uncheck();
  assert.equal((await readScene(page)).checksum, paused.checksum, 'New sprites inherited the disabled glow setting');
  await movement.check();
  await expect.poll(async () => (await readScene(page)).checksum).not.toBe(paused.checksum);
  await movement.uncheck();
  await page.getByRole('button', { name: 'Reset markers' }).click();
  assert.equal((await readScene(page)).checksum, paused.checksum, 'All paused sprites return to their own starts');
  await page.setViewportSize({ width: 800, height: 800 });
  const resized = await readScene(page);
  assert.ok(resized.width > paused.width && resized.white > 0 && resized.error === 0);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal((await readScene(page)).checksum, paused.checksum, 'Resizing preserves combined lighting');
});

test('FPS measures animated draws and starts fresh after sprite and effect changes', async ({ demoPage: page }) => {
  const fps = page.locator('#fps');
  const movement = page.getByLabel('Movement', { exact: true });
  const flicker = page.getByLabel('Flicker', { exact: true });
  const add = page.getByRole('button', { name: 'Add sprite' });
  assert.equal(await fps.textContent(), '— FPS', 'An idle scene has no running frame rate');

  // Advance one animation frame per jump, independently of the test machine’s refresh rate.
  await page.clock.install({ time: new Date('2026-01-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T12:00:01Z'));
  const frames = async (count: number, interval: number) => {
    for (let i = 0; i < count; i++) await page.clock.fastForward(interval);
  };
  await movement.check();
  await frames(5, 250);
  assert.equal(await fps.textContent(), '4.0 FPS');
  await add.click();
  assert.equal(await fps.textContent(), '— FPS');
  await frames(3, 500);
  assert.equal(await fps.textContent(), '2.0 FPS', 'Only intervals since the addition count');
  await movement.uncheck();
  assert.equal(await fps.textContent(), '— FPS');
  await flicker.check();
  await frames(5, 250);
  assert.equal(await fps.textContent(), '4.0 FPS', 'Flicker alone schedules frames');
  await page.getByLabel('Shadows', { exact: true }).uncheck();
  assert.equal(await fps.textContent(), '— FPS');
});

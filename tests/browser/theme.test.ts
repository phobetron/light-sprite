import type { Page } from 'playwright/test';
import { expect, test } from '../support/browser-fixture';
import { readScene, setRange } from '../support/demo';

const themes = {
  light: { background: '#ffffff', foreground: 'rgb(40, 40, 40)', ring: 'rgb(197, 50, 70)' },
  dark: { background: '#0a0a0a', foreground: 'rgb(230, 230, 230)', ring: 'rgb(236, 88, 101)' },
};

async function expectTheme(page: Page, theme: keyof typeof themes) {
  const { background, foreground } = themes[theme];
  const root = page.locator('html');
  if (theme === 'dark') await expect(root).toHaveClass(/\bdark\b/);
  else await expect(root).not.toHaveClass(/\bdark\b/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', background);
  await expect(page.locator('body')).toHaveCSS('color', foreground);
  const target = theme === 'dark' ? 'light' : 'dark';
  const toggle = page.getByRole('button', { name: `Switch to ${target} mode`, exact: true });
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeEnabled();
  return toggle;
}

test.use({ colorScheme: 'light' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('oscillate-wildly:theme', 'dark'));
});

test('Light Sprite follows live system changes until a keyboard choice, then saves its own preference', async ({ demoPage: page }) => {
  const github = page.getByRole('link', { name: 'GitHub', exact: true });
  await expect(page.getByRole('heading', { name: 'Light Sprite', level: 1, exact: true })).toBeVisible();
  await expect(github).toHaveAttribute('href', 'https://github.com/phobetron/light-sprite');
  await expectTheme(page, 'light');

  await page.emulateMedia({ colorScheme: 'dark' });
  const darkToggle = await expectTheme(page, 'dark');

  await page.getByRole('button', { name: 'Add sprite', exact: true }).click();
  const shadows = page.getByLabel('Shadows', { exact: true });
  await shadows.uncheck();
  await setRange(page, 'Movement transition (s)', '1.25');

  const before = await readScene(page);
  await github.press('Tab');
  await expect(darkToggle).toBeFocused();
  await expect(darkToggle).toHaveCSS('outline-style', 'solid');
  await expect(darkToggle).toHaveCSS('outline-width', '3px');
  await expect(darkToggle).toHaveCSS('outline-offset', '3px');
  await expect(darkToggle).toHaveCSS('outline-color', themes.dark.ring);
  await darkToggle.press('Space');

  const lightToggle = await expectTheme(page, 'light');
  await expect(lightToggle).toBeFocused();
  await expect(lightToggle).toHaveCSS('outline-color', themes.light.ring);
  expect((await readScene(page)).checksum).toBe(before.checksum);
  await expect(page.locator('#sprite-count')).toHaveText('2 sprites');
  await expect(shadows).not.toBeChecked();
  await expect(page.getByLabel('Movement', { exact: true })).not.toBeChecked();
  await expect(page.getByLabel('Movement transition (s)', { exact: true })).toHaveValue('1.25');

  const preferences = await page.evaluate(() => ({
    lightSprite: localStorage.getItem('light-sprite:theme'),
    oscillateWildly: localStorage.getItem('oscillate-wildly:theme'),
  }));
  expect(preferences).toEqual({ lightSprite: 'light', oscillateWildly: 'dark' });

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  }
  await expectTheme(page, 'light');
  await page.reload();
  await expectTheme(page, 'light');
});

test('The scene spans the mobile viewport above inset settings in both themes', async ({ demoPage: page }) => {
  await page.setViewportSize({ width: 320, height: 812 });
  const scene = page.locator('#scene');
  await page.getByText('Pointer influence', { exact: true }).click();
  const settings = page.getByRole('group', { name: 'Pointer influence settings', exact: true });

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expectTheme(page, colorScheme);
    await expect(scene).toBeVisible();
    await expect(settings).toBeVisible();
    const sceneBox = await scene.boundingBox();
    const settingsBox = await settings.boundingBox();
    expect([sceneBox!.x, sceneBox!.width]).toEqual([0, 320]);
    await expect(page.locator('.stage-shell')).toHaveCSS('border-radius', '0px');
    await expect(page.locator('.stage-shell')).toHaveCSS('border-width', '0px');
    expect(sceneBox!.y + sceneBox!.height).toBeLessThanOrEqual(settingsBox!.y);
    expect(settingsBox!.x).toBeGreaterThan(0);
    expect(settingsBox!.x + settingsBox!.width).toBeLessThanOrEqual(320);
    const { scrollWidth, clientWidth } = await page.locator('html').evaluate(root => ({
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  }
});

test('Sprite and stimulus controls stay separate in a short landscape preview', async ({ demoPage: page }) => {
  await page.setViewportSize({ width: 812, height: 320 });
  await page.getByText('Movement settings', { exact: true }).click();
  const count = await page.getByRole('group', { name: 'Sprite count' }).boundingBox();
  const stimulus = await page.getByRole('button', { name: 'Hold to react' }).boundingBox();
  expect(count!.y + count!.height).toBeLessThanOrEqual(stimulus!.y);
});

test('settings expand below their own headings without moving or resizing the scene', async ({ demoPage: page }) => {
  const stage = page.locator('#scene');
  const before = (await stage.boundingBox())!;
  const pointer = page.getByText('Pointer influence', { exact: true });
  const start = (await pointer.boundingBox())!;
  await pointer.click();
  const settings = page.locator('#pointer-settings');
  await expect(settings).toBeVisible();
  const opened = (await settings.boundingBox())!;
  expect(opened.y).toBeGreaterThanOrEqual(start.y + start.height);
  expect(opened.x + opened.width).toBeLessThan(before.x);
  expect(await pointer.boundingBox()).toEqual(start);
  expect(await stage.boundingBox()).toEqual(before);
  await pointer.press('ArrowDown');
  const effects = page.getByText('Effect settings', { exact: true });
  await expect(effects).toBeFocused();
  await effects.press('Enter');
  await expect(page.getByRole('slider', { name: 'Glow intensity' })).toBeVisible();
  await expect(settings).toBeVisible();
  await page.getByText('Flicker settings', { exact: true }).click();
  await page.getByText('Movement settings', { exact: true }).click();
  await expect(settings).toBeVisible();
  await expect(page.locator('#flicker-settings')).toBeVisible();
  await expect(page.locator('#movement-settings')).toBeVisible();
  const after = (await stage.boundingBox())!;
  expect([after.x, after.width, after.height]).toEqual([before.x, before.width, before.height]);
});

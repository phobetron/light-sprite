import type { Response } from 'playwright/test';
import { expect, test } from '../support/browser-fixture';

test('the demo loads its assets and runs under the GitHub Pages project path', async ({ page, assets }) => {
  const demoUrl = new URL('/light-sprite/', assets.origin).href;
  const responses: Response[] = [];
  page.on('response', response => {
    const type = response.request().resourceType();
    if (type === 'script' || type === 'stylesheet') responses.push(response);
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(demoUrl);

  await expect(page.locator('body')).toHaveCSS('color', 'rgb(40, 40, 40)');
  await expect(page.locator('#status')).toHaveText('');
  await page.getByRole('button', { name: 'Add sprite', exact: true }).click();
  await expect(page.locator('#sprite-count')).toHaveText('2 sprites');

  for (const type of ['script', 'stylesheet']) {
    expect(responses.some(response => response.request().resourceType() === type), `Loaded a ${type}`).toBe(true);
  }
  for (const response of responses) {
    expect(response.url().startsWith(demoUrl), `Asset URL under ${demoUrl}: ${response.url()}`).toBe(true);
    expect(response.ok(), response.url()).toBe(true);
  }
  const icon = await page.locator('link[rel="icon"]').evaluate((link: HTMLLinkElement) => link.href);
  expect(icon.startsWith(demoUrl), `Favicon URL under ${demoUrl}: ${icon}`).toBe(true);
  const favicon = await page.request.get(icon);
  expect(favicon.ok(), icon).toBe(true);
  expect(favicon.headers()['content-type']).toBe('image/svg+xml');
});

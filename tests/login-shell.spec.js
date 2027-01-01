import { expect, test } from '@playwright/test';

test('operator key entry stays accessible through errors and visibility changes', async ({ page }) => {
  await page.goto('/dashboard');
  const key = page.getByLabel('Operator key');
  await expect(key).toBeVisible();
  await key.fill('incorrect-key');
  await page.getByRole('button', { name: 'Show key' }).click();
  await expect(key).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide key' }).click();
  await expect(key).toHaveAttribute('type', 'password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('invalid');
  await expect(key).toHaveAttribute('aria-invalid', 'true');
  await expect(key).toBeFocused();
  await key.fill('synthetic-test-juniper-key');
  await expect(key).not.toHaveAttribute('aria-invalid', 'true');
  await page.route('**/api/operator', async (route) => {
    if (route.request().method() === 'POST') await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Signing in…' })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Juniper Studio' })).toBeVisible();
});

test('login shell fits a narrow viewport and reduced motion', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Open your workspace' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Verification workspace', exact: true })).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  const mobileBlur = await page.locator('.login-panel').evaluate((panel) => getComputedStyle(panel).backdropFilter);
  expect(mobileBlur).toContain('blur(10px)');
  const transition = await page.getByRole('button', { name: 'Sign in' }).evaluate((button) => getComputedStyle(button).transitionDuration);
  expect(transition).toBe('0s');
  await page.screenshot({ path: testInfo.outputPath('login-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test('desktop shell keeps reviewer panels solid', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Open your workspace' })).toBeVisible();
  const glass = await page.evaluate(() => ({
    header: getComputedStyle(document.querySelector('.site-header')).backdropFilter,
    entry: getComputedStyle(document.querySelector('.login-panel')).backdropFilter,
  }));
  expect(glass.header).toContain('blur(18px)');
  expect(glass.entry).toContain('blur(18px)');
  await page.screenshot({ path: testInfo.outputPath('login-desktop.png'), fullPage: true });
  await page.getByLabel('Operator key').fill('synthetic-test-juniper-key');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Juniper Studio' })).toBeVisible();
  const panelStyle = await page.locator('.check-list').evaluate((panel) => ({
    background: getComputedStyle(panel).backgroundColor,
    blur: getComputedStyle(panel).backdropFilter,
  }));
  expect(panelStyle.background).toBe('rgb(255, 255, 255)');
  expect(panelStyle.blur).toBe('none');
  await page.screenshot({ path: testInfo.outputPath('workspace-desktop.png'), fullPage: true });
});

test('reduced transparency keeps chrome and login panel solid', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Open your workspace' })).toBeVisible();
  const surfaces = await page.evaluate(() => ({
    header: getComputedStyle(document.querySelector('.site-header')).backdropFilter,
    entry: getComputedStyle(document.querySelector('.login-panel')).backdropFilter,
  }));
  expect(surfaces).toEqual({ header: 'none', entry: 'none' });
});

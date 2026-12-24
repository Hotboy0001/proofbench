import { expect, test } from '@playwright/test';

async function openIdStep(page, changeName = false) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Use sample details' }).click();
  if (changeName) await page.getByLabel('Full name').fill('Jamie River');
  await page.getByRole('button', { name: 'Continue to ID photo' }).click();
}

async function readSampleId(page) {
  await page.getByRole('button', { name: 'Use sample ID' }).click();
  await page.getByRole('button', { name: 'Continue to selfie' }).click();
  await expect(page.getByRole('heading', { name: 'Take a selfie' })).toBeVisible();
}

async function compare(page, sample) {
  await page.getByRole('button', { name: sample }).click();
  await page.getByRole('button', { name: 'Compare faces' }).click();
  await expect(page.getByRole('heading', { name: 'Verification results' })).toBeVisible();
}

test('reads real ID pixels, compares both faces, and keeps requests local', async ({ page, baseURL }, testInfo) => {
  const external = [];
  page.on('request', (request) => {
    if (!request.url().startsWith(baseURL + '/') || request.method() !== 'GET') external.push(request.url());
  });

  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto('/');
  await page.screenshot({ path: testInfo.outputPath('desktop.png') });
  await openIdStep(page);
  await readSampleId(page);
  await expect(page.locator('#id-summary')).toHaveText('ID text matched both details.');
  await compare(page, 'Use sample selfie');
  await expect(page.locator('#outcome')).toHaveText('All prototype checks matched.');
  await expect(page.locator('.result .flag')).toHaveText(['Match', 'Match', 'Match']);
  await page.getByText('View extracted ID text').click();
  await expect(page.locator('#ocr-text')).toContainText('Avery Morgan');
  await expect(page.locator('#ocr-text')).toContainText('1995-06-18');
  await page.screenshot({ path: testInfo.outputPath('results.png') });

  await page.getByRole('button', { name: 'Try another selfie' }).click();
  await compare(page, 'Use different face');
  await expect(page.locator('#outcome')).toContainText('Needs review');
  await expect(page.locator('.result .flag')).toHaveText(['Match', 'Match', 'Difference']);

  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByLabel('Full name')).toHaveValue('');
  await expect(page.getByLabel('Date of birth')).toHaveValue('');
  await page.getByRole('button', { name: 'Use sample details' }).click();
  await page.getByRole('button', { name: 'Continue to ID photo' }).click();
  await expect(page.getByRole('button', { name: 'Continue to selfie' })).toBeHidden();
  expect(external).toEqual([]);
});

test('reports a name mismatch and accepts an uploaded selfie on mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openIdStep(page, true);
  await readSampleId(page);
  await expect(page.locator('#id-summary')).toContainText('needs review');
  await page.locator('[data-capture="selfie"] input').setInputFiles({
    name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('invalid'),
  });
  await expect(page.locator('[data-capture="selfie"] .feedback')).toContainText('Choose a JPG');
  await page.locator('[data-capture="selfie"] input').setInputFiles('src/samples/avery-selfie-v2.jpg');
  await page.getByRole('button', { name: 'Compare faces' }).click();
  await expect(page.locator('#outcome')).toContainText('Needs review');
  await expect(page.locator('.result .flag')).toHaveText(['Difference', 'Match', 'Match']);
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(375);
  await page.screenshot({ path: testInfo.outputPath('mobile.png'), fullPage: true });
});

test('captures a camera frame and stops the stream', async ({ page, context }) => {
  await context.grantPermissions(['camera']);
  await page.addInitScript(() => {
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await original(constraints);
      window.testCameraStream = stream;
      return stream;
    };
  });
  await openIdStep(page);
  await page.getByRole('button', { name: 'Open camera' }).click();
  await expect(page.getByLabel('ID camera preview')).toBeVisible();
  await page.getByRole('button', { name: 'Take photo' }).click();
  await expect(page.getByAltText('Selected ID image')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Read ID again' })).toBeEnabled();
  expect(await page.evaluate(() => window.testCameraStream.getVideoTracks()[0].readyState)).toBe('ended');
});

test('reports an unreadable ID and a photo without a usable face', async ({ page }) => {
  await openIdStep(page);
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 400;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 600, 400);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('[data-capture="document"] input[type=file]').setInputFiles({
    name: 'blank.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64'),
  });
  await page.getByRole('button', { name: 'Continue for review' }).click();
  await expect(page.locator('#id-summary')).toContainText('needs review');
  await compare(page, 'Use sample selfie');
  await expect(page.locator('.result .flag')).toHaveText(['Could not read', 'Could not read', 'Could not compare']);
});

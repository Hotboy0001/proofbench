import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { readImage } from '../server/ocr.ts';
import { readDocument } from '../src/verification.js';

const details = { name: 'Taylor Rivers', birth: '1993-04-06' };
const regions = {
  card: { left: 12, top: 35, right: 90, bottom: 83 },
  name: { left: 39, top: 44, right: 74, bottom: 58 },
  birth: { left: 39, top: 66, right: 78, bottom: 73 },
  dateOrder: 'mdy',
};

function syntheticPhoto(labels = true) {
  return sharp(Buffer.from(`<svg width="1000" height="1100" xmlns="http://www.w3.org/2000/svg">
    <rect width="1000" height="1100" fill="#dbd4ca"/>
    <text x="150" y="110" font-family="Arial" font-size="44">BACKDROP 74823711</text>
    <rect x="120" y="390" width="780" height="515" rx="18" fill="#f5f3e8" stroke="#756858" stroke-width="2"/>
    <g font-family="Arial" fill="#14201a">
      <text x="216" y="455" font-size="32">PROOFBENCH FICTIONAL ID</text>
      <text x="408" y="535" font-size="42" font-weight="bold">${labels ? '1,2 ' : ''}TAYLOR</text>
      <text x="465" y="595" font-size="42" font-weight="bold">RIVERS</text>
      <text x="410" y="770" font-size="44" font-weight="bold">04-06-1993</text>
      <text x="405" y="847" font-size="31">ISS 05-01-2026</text>
      <text x="220" y="996" font-size="35">SURFACE 928828</text>
    </g>
  </svg>`)).jpeg().toBuffer();
}

test('reads marked name and date on a cluttered synthetic photo using server OCR', async () => {
  const photo = await syntheticPhoto();
  const result = await readImage(photo, details, regions);
  expect(result.fields.map((field) => field.state)).toEqual(['match', 'match']);
  expect(result.text).toMatch(/Marked name/);
  expect(result.text).not.toMatch(/BACKDROP|SURFACE/);
  expect(result.fields[1].extracted).toBe('04-06-1993');
});

test('recognizes numbered labels and sends truncated or conflicting dates to review', () => {
  const text = '1,2 TAYLOR\nRIVERS\n3 DOB 04-16-1993\nISS 05-01-2026';
  const expected = { ...details, birth: '1993-04-16' };
  expect(readDocument(text, expected).map((field) => field.state)).toEqual(['match','match']);
  expect(readDocument(text.replace('04-16-1993', '04-16-19'), expected)[1].state).toBe('unreadable');
  expect(readDocument('3 DOB 04-16-19 ISS 05-01-2026', expected)[1].state).toBe('unreadable');
  expect(readDocument('3 D.O.B. 04-16-1993', expected)[1].state).toBe('match');
  expect(readDocument(text + '\n3 DOB 04-17-1993', expected)[1].state).toBe('unreadable');
  expect(readDocument(text, details, { birth: '04-06-1993' })[1].state).toBe('unreadable');
  expect(readDocument(text, details, { birth: '04-06-1993', dateOrder: 'mdy' })[1].state).toBe('match');
  expect(readDocument(text, details, { birth: '04-06-1993', dateOrder: 'dmy' })[1].state).toBe('different');
  expect(readDocument(text, details, { birth: '' })[1].state).toBe('unreadable');
  expect(readDocument(text, details, { birth: '04-06-19 ISS 05-01-2026', dateOrder: 'mdy' })[1].state).toBe('unreadable');
});

test('marks the card and separate OCR fields using keyboard-accessible controls', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.getByLabel('Full name').fill(details.name);
  await page.getByLabel('Date of birth').fill(details.birth);
  await page.getByRole('button', { name: 'Continue to ID photo' }).click();
  await page.locator('[data-capture="document"] input[type=file]').setInputFiles({
    name: 'synthetic-numbered-card.jpg', mimeType: 'image/jpeg', buffer: await syntheticPhoto(false),
  });
  const editor = page.locator('#ocr-region-picker');
  await editor.locator('summary').click();
  for (const area of ['card', 'name', 'birth']) {
    await editor.getByLabel('Area to mark').selectOption(area);
    for (const [edge, value] of Object.entries(regions[area])) await editor.locator('[data-edge="' + edge + '"]').fill(String(value));
    await editor.getByRole('button', { name: 'Set area from edges' }).click();
  }
  await editor.getByLabel('Date order').selectOption('mdy');
  await expect(editor.locator('#ocr-area-status')).toHaveText('Marked areas · card, name, date of birth');
  await page.screenshot({ path: testInfo.outputPath('mark-fields.png'), fullPage: true });
  await page.getByRole('button', { name: 'Read ID again' }).click();
  await page.getByRole('button', { name: 'Continue to selfie' }).click();
  await expect(page.locator('#id-summary')).toHaveText('ID text matched both details.');
});

function angledOhioStylePhoto(muted = false) {
  const surface = muted ? '#d6b89f' : '#c49b83';
  const card = muted ? '#b2c5b0' : '#d4e9dc';
  const border = muted ? 'none' : '#617d75';
  return sharp(Buffer.from(`<svg width="1000" height="1300" xmlns="http://www.w3.org/2000/svg">
    <rect width="1000" height="1300" fill="${surface}"/>
    <path d="M0 105h1000M0 1050h1000" stroke="#574438" stroke-width="8"/>
    <text x="220" y="240" font-family="Arial" font-size="44">BACKGROUND TEXT</text>
    <g transform="rotate(-5 500 730)" font-family="Arial">
      <rect x="95" y="470" width="810" height="500" rx="16" fill="${card}" stroke="${border}" stroke-width="2"/>
      ${muted
        ? '<text x="288" y="552" font-size="25" font-weight="bold">DENTIFCATION CARD</text><text x="655" y="741" font-size="28" font-weight="bold">NONDRIVER</text>'
        : '<text x="155" y="549" font-size="40" font-weight="bold">OHIO STYLE · FICTIONAL ID</text>'}
      <text x="371" y="626" font-size="32" font-weight="bold">TAYLOR</text>
      <text x="371" y="653" font-size="31" font-weight="bold">RIVERS</text>
      <text x="410" y="728" font-size="30">ISS 03-08-2025</text>
      <text x="410" y="810" font-size="30">EXP 03-08-2030</text>
      <text x="${muted ? 213 : 155}" y="953" font-size="${muted ? 28 : 34}" font-weight="bold">04-06-1993</text>
    </g>
  </svg>`)).jpeg().toBuffer();
}

test('automatically crops a tilted card and reads fields by layout', async () => {
  const result = await readImage(await angledOhioStylePhoto(), details);
  expect(result.autoCropped).toBe(true);
  expect(result.text).not.toContain('BACKGROUND TEXT');
  expect(result.fields.map(({state}) => state)).toEqual(['match', 'match']);
  expect(result.fields[1].extracted).toBe('04-06-1993');
});

test('crops a low-contrast card after upload and keeps correction tools hidden', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Full name').fill('Jordan Rivera');
  await page.getByLabel('Date of birth').fill(details.birth);
  await page.getByRole('button', { name: 'Continue to ID photo' }).click();
  await page.getByLabel('Choose ID image').setInputFiles({
    name: 'tilted-synthetic-id.jpg', mimeType: 'image/jpeg', buffer: await angledOhioStylePhoto(true),
  });
  await expect(page.locator('[data-capture="document"] .feedback')).toHaveText('Card cropped automatically. Name and date of birth read.');
  await expect(page.locator('#ocr-region-picker')).toBeHidden();
  await page.getByRole('button', { name: 'Continue to selfie' }).click();
  await expect(page.locator('#id-summary')).toContainText('needs review');
});


test('offers manual correction only for the unreadable field', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Full name').fill(details.name);
  await page.getByLabel('Date of birth').fill(details.birth);
  await page.getByRole('button', { name: 'Continue to ID photo' }).click();
  await page.getByLabel('Choose ID image').setInputFiles({
    name: 'synthetic-missing-date-label.jpg', mimeType: 'image/jpeg', buffer: await syntheticPhoto(),
  });
  await expect(page.locator('[data-capture="document"] .feedback')).toContainText('Could not read the date of birth.');
  const editor = page.locator('#ocr-region-picker');
  await editor.locator('summary').click();
  await expect(editor.getByLabel('Area to mark')).toHaveValue('birth');
  await expect(editor.locator('option[value="name"]')).toHaveAttribute('hidden', '');
  await expect(page.getByRole('button', { name: 'Continue for review' })).toBeVisible();
});

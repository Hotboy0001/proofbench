import { expect, test } from '@playwright/test';

const juniper = { Authorization: 'Bearer synthetic-test-juniper-key' };
const northstar = { Authorization: 'Bearer synthetic-test-northstar-key' };

async function reviewEvidence({ page, context, request, baseURL }, testInfo, decision) {
  test.setTimeout(210_000);
  const approved = decision === 'approved';
  const name = approved ? 'Avery Morgan' : 'Jamie River';
  const note = approved ? 'The synthetic identity check passed.' : 'The name differs from the sample ID.';
  const reference = 'housingbridge-demo-applicant-' + decision;
  await page.goto('/dashboard');
  await page.getByLabel('Operator key').fill('synthetic-test-juniper-key');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Juniper Studio' })).toBeVisible();
  await page.getByLabel('Customer reference').fill(reference);
  await page.getByRole('button', { name: 'Create check' }).click();
  await expect(page.getByRole('heading', { name: reference })).toBeVisible();
  const id = await page.locator('#detail-id').textContent();
  const statusUrl = '/v1/checks/by-reference/' + reference;
  await page.getByRole('button', { name: 'Create one-time link' }).click();
  const link = page.getByLabel('One-time link');
  await expect(link).toHaveValue(new RegExp('check=' + id + '#'));
  const invite = await link.inputValue();
  expect(invite).toMatch(new RegExp('check=' + id + '#'));

  const applicant = await context.newPage();
  await applicant.bringToFront();
  await applicant.goto(invite);
  await applicant.getByRole('button', { name: 'Use sample details' }).click();
  await applicant.getByLabel('Full name').fill(name);
  await applicant.getByLabel('I am using fictional details and synthetic photos.').check();
  await applicant.getByRole('button', { name: 'Continue to ID photo' }).click();
  await applicant.getByRole('button', { name: 'Use sample ID' }).click();
  await applicant.getByRole('button', { name: 'Continue to selfie' }).click();
  await applicant.getByRole('button', { name: 'Use sample selfie' }).click();
  await applicant.getByRole('button', { name: 'Submit for verification' }).click();
  await expect(applicant.locator('#outcome')).toHaveText('Submission saved for secondary verification.', { timeout: 90_000 });
  const status = await request.get(statusUrl, { headers: juniper });
  expect(status.headers()['cache-control']).toBe('no-store');
  expect(await status.json()).toEqual({ id, status: 'needs_review' });
  expect((await request.get(statusUrl, { headers: northstar })).status()).toBe(404);
  await expect(applicant.locator('.result .flag')).toHaveText([approved ? 'Match' : 'Difference','Match','Match']);
  expect(new URL(applicant.url()).hash).toBe('');

  await applicant.reload();
  await expect(applicant.locator('#outcome')).toHaveText('Submission saved for secondary verification.', { timeout: 90_000 });
  await applicant.close();
  const secondContext = await context.browser().newContext();
  try {
    const duplicate = await secondContext.newPage();
    await duplicate.goto(invite);
    await expect(duplicate.locator('#applicant-session')).toHaveText('This invitation expired or has already been used.');
  } finally {
    await secondContext.close();
  }

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('heading', { name: 'Saved evidence' })).toBeVisible();
  await expect(page.locator('#entered')).toContainText(name);
  await expect(page.locator('.field-evidence').first()).toContainText('Full Name · OCR: Avery Morgan');
  await expect(page.locator('.field-evidence').first()).toContainText('Browser barcode: Unavailable');
  await expect(page.getByAltText('Submitted ID photo')).toBeVisible();
  await expect(page.getByAltText('Submitted selfie')).toBeVisible();
  const ownPhoto = await request.get('/v1/checks/' + id + '/photo/document', { headers: juniper });
  expect(ownPhoto.status()).toBe(200);
  expect(ownPhoto.headers()['cache-control']).toBe('no-store');
  expect((await ownPhoto.body()).subarray(0, 2)).toEqual(Buffer.from([255,216]));
  for (const suffix of ['', '/photo/document', '/photo/selfie']) {
    expect((await request.get('/v1/checks/' + id + suffix, { headers: northstar })).status()).toBe(404);
  }
  expect((await request.post('/v1/checks/' + id + '/rechecks', { headers: northstar, data: {} })).status()).toBe(404);
  expect((await request.get(baseURL + '/api/applicant/' + id)).status()).toBe(401);
  expect((await request.post('/v1/checks/' + id + '/review', {
    headers: juniper, data: { decision: 'retry_required', note: 'Awaiting OCR.' },
  })).status()).toBe(409);

  await page.getByRole('button', { name: 'Run secondary OCR' }).click();
  await expect(page.locator('#detail-message')).toHaveText('Secondary OCR saved.');
  await expect(page.locator('#runs li').filter({ hasText: `Entered ${name} · Read Avery Morgan` })).toHaveCount(2);
  await page.getByRole('button', { name: 'Compare saved faces' }).click();
  await expect(page.locator('#face-recheck')).toContainText('Secondary face comparison saved', { timeout: 90_000 });
  await page.getByRole('combobox').selectOption(decision);
  await page.getByLabel('Review note').fill(note);
  await page.getByRole('button', { name: 'Save decision' }).click();
  await expect(page.locator('#review-note')).toContainText(approved ? 'Approved' : 'Retake requested');
  expect(await (await request.get(statusUrl, { headers: juniper })).json()).toEqual({ id, status: decision });
  expect((await request.get(statusUrl, { headers: northstar })).status()).toBe(404);
  await page.screenshot({ path: testInfo.outputPath('review-workspace.png'), fullPage: true });
  const saved = await request.get('/v1/checks/' + id, { headers: juniper });
  expect(await saved.json()).toMatchObject({
    status: decision,
    details: {
      full_name: name, birth_date: '1995-06-18',
      ocr_regions: {},
    },
    runs: [{ kind: 'initial' }, { kind: 'secondary' }],
    face_runs: [{ result: { state: 'match' } }],
    review: { decision, note },
  });
}

test('saves evidence and OCR for secondary verification', async ({ page, context, request, baseURL }, testInfo) => {
  await reviewEvidence({ page, context, request, baseURL }, testInfo, 'retry_required');
});

test('publishes explicit approval for a passing identity review', async ({ page, context, request, baseURL }, testInfo) => {
  await reviewEvidence({ page, context, request, baseURL }, testInfo, 'approved');
});

test('keeps retry keys tenant scoped and rejects stale invitations', async ({ request, playwright, baseURL }) => {
  const headers = { ...juniper, 'Idempotency-Key': 'test-create-123' };
  const first = await request.post('/v1/checks', { headers, data: { customer_reference: 'Synthetic retry' } });
  expect(first.status()).toBe(201);
  const check = await first.json();
  const repeated = await request.post('/v1/checks', { headers, data: { customer_reference: 'Synthetic retry' } });
  expect(repeated.status()).toBe(200);
  expect((await repeated.json()).id).toBe(check.id);
  expect((await request.post('/v1/checks', { headers, data: { customer_reference: 'Different reference' } })).status()).toBe(409);
  expect((await request.post('/v1/checks', {
    headers: { ...northstar, 'Idempotency-Key': 'test-create-123' }, data: { customer_reference: 'Northstar retry' },
  })).status()).toBe(201);
  const url = '/v1/checks/' + check.id + '/invitation';
  expect((await request.post(url, { headers: northstar, data: {} })).status()).toBe(404);
  const original = await (await request.post(url, { headers: juniper, data: {} })).json();
  const replacement = await (await request.post(url, { headers: juniper, data: {} })).json();
  const exchange = '/api/applicant/' + check.id + '/exchange';
  const token = (invite) => new URL(invite.url).hash.slice(1);
  expect((await request.post(exchange, { data: { token: token(original) } })).status()).toBe(410);
  const [one, two] = await Promise.all([
    playwright.request.newContext({ baseURL }), playwright.request.newContext({ baseURL }),
  ]);
  try {
    const attempts = await Promise.all([one, two].map((client) => client.post(exchange, { data: { token: token(replacement) } })));
    expect(attempts.map((result) => result.status()).sort()).toEqual([200,410]);
  } finally {
    await Promise.all([one.dispose(), two.dispose()]);
  }
  expect((await request.post(url, { headers: juniper, data: {} })).status()).toBe(409);
});

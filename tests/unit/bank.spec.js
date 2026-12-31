import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openBank } from '../../server/bank.ts';

describe('review evidence persistence', () => {
  it('keeps OCR and browser-reported barcode values separate across a restart', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'proofbench-review-test-'));
    let bank;
    try {
      bank = await openBank(directory, ['juniper-test', 'northstar-test']);
      const { check } = await bank.create('juniper', 'synthetic-applicant', 'field-comparison');
      const invitation = await bank.invite('juniper', check.id);
      const token = await bank.exchange(check.id, invitation.token);
      await bank.submit(check.id, token, {
        full_name: 'Avery Morgan', birth_date: '1995-06-18',
        document_photo: new Uint8Array([1]), document_back_photo: new Uint8Array([2]), selfie_photo: new Uint8Array([3]),
        client_face: {}, ocr_regions: {},
      }, {
        text: 'Synthetic OCR', fields: [],
        structured: { postal_code: { value: '43213', source: 'visual_ocr' } },
        reportedBarcode: { postal_code: { value: '99999', source: 'browser_reported_barcode' } },
      });
      await bank.close();
      bank = null;
      bank = await openBank(directory, ['juniper-test', 'northstar-test']);
      const detail = await bank.detail('juniper', check.id);
      expect(detail.runs[0]).toMatchObject({
        structured: { postal_code: { value: '43213' } },
        reported_barcode: { postal_code: { value: '99999', source: 'browser_reported_barcode' } },
      });
      await expect(bank.detail('northstar', check.id)).rejects.toMatchObject({ status: 404 });
    } finally {
      if (bank) await bank.close();
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);
});

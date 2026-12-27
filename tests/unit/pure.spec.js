import { describe, expect, it } from 'vitest';
import { normalizeDate, normalizeName } from '../../src/verification.js';
import { mergeIdFields } from '../../src/id-fields.js';
import { validArea } from '../../src/document-ocr.js';

describe('name and date normalization', () => {
  it('normalizes diacritics, apostrophes, spacing and empty input', () => {
    expect(normalizeName("  José   O’Neil ")).toBe('jose oneil');
    expect(normalizeName('')).toBe('');
  });

  it('validates date order, ambiguity, leap days and year bounds', () => {
    expect(normalizeDate('2024-02-29')).toBe('2024-02-29');
    expect(normalizeDate('02/29/2024', 'mdy')).toBe('2024-02-29');
    expect(normalizeDate('29/02/2024', 'dmy')).toBe('2024-02-29');
    expect(normalizeDate('02/03/2024')).toBe('');
    expect(normalizeDate('02/29/2023', 'mdy')).toBe('');
    expect(normalizeDate('1899-01-01')).toBe('');
  });
});

describe('field merge and region bounds', () => {
  const visual = { postal_code: { value: '43213', confidence: 75, source: 'visual_ocr' } };
  const barcode = { postal_code: { value: '43213', confidence: 99, source: 'barcode' } };

  it('keeps visual fields and upgrades agreeing barcode fields', () => {
    expect(mergeIdFields(visual).postal_code.source).toBe('visual_ocr');
    expect(mergeIdFields({}, barcode).postal_code.status).toBe('barcode_only');
    expect(mergeIdFields(visual, barcode).postal_code).toMatchObject({ source: 'barcode', confidence: 99, status: 'agreement' });
  });

  it('marks conflicting sources', () => {
    expect(mergeIdFields(visual, { postal_code: { ...barcode.postal_code, value: '99999' } }).postal_code)
      .toMatchObject({ status: 'conflict', conflict_with: '43213' });
  });

  it('compares normalized values without treating punctuation as a conflict', () => {
    expect(mergeIdFields({ expiration_date: { value: '08-27-2027', normalized_value: '2027-08-27' } },
      { expiration_date: { value: '2027/08/27' } }).expiration_date.status).toBe('agreement');
  });

  it('rejects tiny, inverted and out-of-bounds areas', () => {
    expect(validArea({ left: 0, top: 0, right: 2, bottom: 2 })).toBe(true);
    expect(validArea({ left: 0, top: 0, right: 1, bottom: 1 })).toBe(false);
    expect(validArea({ left: 4, top: 0, right: 2, bottom: 5 })).toBe(false);
    expect(validArea({ left: -1, top: 0, right: 10, bottom: 10 })).toBe(false);
  });
});

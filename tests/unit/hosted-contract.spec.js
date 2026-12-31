import { describe, expect, it } from 'vitest';
import { isPreset, isReference, isRevision, signClaim, verifyClaim } from '../../server/hosted-contract.ts';

describe('hosted verification contract', () => {
  const key = 'synthetic-test-key-'.repeat(3);
  it('binds signatures to the purpose and rejects tampering', () => {
    const token = signClaim(key, 'pb-hosted-v1', { reference: 'sample', revision: 2 });
    expect(verifyClaim(key, 'pb-hosted-v1', token)).toEqual({ reference: 'sample', revision: 2 });
    expect(verifyClaim(key, 'hb-review-v1', token)).toBeNull();
    expect(verifyClaim(key, 'pb-hosted-v1', token + 'x')).toBeNull();
  });
  it('rejects unbounded references, revisions and presets', () => {
    expect(isReference('hb-12345678-1234-1234-1234-123456789abc')).toBe(true);
    expect(isReference('../../someone')).toBe(false);
    expect(isRevision(0)).toBe(false);
    expect(isRevision(1.5)).toBe(false);
    expect(isPreset('avery')).toBe(true);
    expect(isPreset('__proto__')).toBe(false);
  });
});

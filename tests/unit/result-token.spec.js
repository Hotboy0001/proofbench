import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { signSandboxResult } from '../../server/result-token.ts';

describe('sandbox result token', () => {
  it('binds the check and reference to a five-minute HMAC token', () => {
    const key = 'a'.repeat(32);
    const token = signSandboxResult(key, 'applicant-1', { id: 'check-1', status: 'approved' }, 1_000);
    const [prefix, payload, signature] = token.split('.');
    expect(prefix).toBe('pb-result-v1');
    expect(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))).toMatchObject({
      reference: 'applicant-1', checkId: 'check-1', status: 'approved', iat: 1_000, exp: 1_300,
    });
    expect(signature).toBe(createHmac('sha256', key).update(prefix + '.' + payload).digest('base64url'));
  });

  it('rejects a short key', () => {
    expect(() => signSandboxResult('short', 'applicant-1', { id: 'check-1', status: 'approved' }))
      .toThrow('at least 32 bytes');
  });
});

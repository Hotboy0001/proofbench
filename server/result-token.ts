import { createHmac } from 'node:crypto';

export function signSandboxResult(
  key: string, reference: string, check: { id: string; status: string }, now = Math.floor(Date.now() / 1000),
) {
  if (Buffer.byteLength(key) < 32) throw new Error('A result signing key of at least 32 bytes is required.');
  const payload = Buffer.from(JSON.stringify({
    iss: 'proofbench-sandbox', aud: 'housingbridge-sandbox', reference,
    checkId: check.id, status: check.status, iat: now, exp: now + 300,
  })).toString('base64url');
  const signature = createHmac('sha256', key).update('pb-result-v1.' + payload).digest('base64url');
  return 'pb-result-v1.' + payload + '.' + signature;
}

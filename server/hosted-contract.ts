import { createHmac, timingSafeEqual } from 'node:crypto';

export const presets = {
  avery: { name: 'Avery Morgan', birth: '1990-04-12' },
  averyFull: { name: 'Avery James Morgan', birth: '1990-04-12' },
} as const;
export type Preset = keyof typeof presets;
export const isPreset = (value: unknown): value is Preset => typeof value === 'string' && Object.hasOwn(presets, value);
export const isReference = (value: unknown): value is string => typeof value === 'string' && /^hb-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
export const isRevision = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1 && Number(value) <= 2147483647;

export function signClaim(key: string, purpose: string, claims: Record<string, unknown>) {
  if (Buffer.byteLength(key) < 32) throw new Error('Signing key too short');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const body = purpose + '.' + payload;
  return body + '.' + createHmac('sha256', key).update(body).digest('base64url');
}
export function verifyClaim(key: string, purpose: string, token: unknown): Record<string, unknown> | null {
  if (Buffer.byteLength(key) < 32 || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== purpose || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2])) return null;
  const expected = createHmac('sha256', key).update(parts[0] + '.' + parts[1]).digest();
  const actual = Buffer.from(parts[2], 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const result: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    return result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : null;
  } catch { return null; }
}

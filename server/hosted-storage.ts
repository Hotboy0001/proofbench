const bucket = 'proofbench-synthetic-evidence';

// A dedicated Supabase Auth user is restricted to this private bucket by RLS.
// No service-role key is needed or accepted.
export function createEvidenceStorage() {
  const origin = process.env.PROOFBENCH_SUPABASE_URL ?? '';
  const publishable = process.env.PROOFBENCH_SUPABASE_PUBLISHABLE_KEY ?? '';
  const email = process.env.PROOFBENCH_STORAGE_USER_EMAIL ?? '';
  const password = process.env.PROOFBENCH_STORAGE_USER_PASSWORD ?? '';
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(origin) || !publishable || !email || !password) {
    throw new Error('Private evidence storage is not configured');
  }
  let session: { token: string; expires: number } | undefined;
  async function token() {
    if (session && session.expires > Date.now() + 60_000) return session.token;
    const response = await fetch(origin + '/auth/v1/token?grant_type=password', {
      method: 'POST', headers: { apikey: publishable, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(15000), redirect: 'error',
    });
    if (!response.ok) throw new Error('Storage authentication unavailable');
    const data = await response.json() as { access_token?: string; expires_in?: number };
    if (!data.access_token || !data.expires_in) throw new Error('Invalid storage session');
    session = { token: data.access_token, expires: Date.now() + data.expires_in * 1000 };
    return session.token;
  }
  async function request(path: string, init: RequestInit = {}) {
    const response = await fetch(origin + '/storage/v1/' + path, {
      ...init, headers: { apikey: publishable, Authorization: 'Bearer ' + await token(), ...init.headers },
      signal: AbortSignal.timeout(20000), redirect: 'error',
    });
    if (!response.ok && response.status !== 404) throw new Error('Evidence storage unavailable');
    return response;
  }
  function pathFor(id: string, kind: 'document' | 'selfie') {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw new Error('Invalid evidence ID');
    return id + '/' + kind + '.jpg';
  }
  return {
    async put(id: string, kind: 'document' | 'selfie', bytes: Buffer) {
      const path = pathFor(id, kind);
      const response = await request('object/' + bucket + '/' + path, {
        method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'false' }, body: new Uint8Array(bytes),
      });
      if (!response.ok) throw new Error('Evidence upload failed');
    },
    async get(id: string, kind: 'document' | 'selfie') {
      const response = await request('object/authenticated/' + bucket + '/' + pathFor(id, kind));
      if (!response.ok) throw new Error('Evidence not found');
      return Buffer.from(await response.arrayBuffer());
    },
    async remove(id: string) {
      const prefixes = (['document', 'selfie'] as const).map(kind => pathFor(id, kind));
      const response = await request('object/' + bucket, {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes }),
      });
      if (!response.ok && response.status !== 404) throw new Error('Evidence deletion failed');
    },
  };
}

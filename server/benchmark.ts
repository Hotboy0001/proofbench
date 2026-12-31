import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import postgres from 'postgres';

// A deliberately narrow, synthetic-only hosting probe. It accepts no uploads.
const key = process.env.PROOFBENCH_BENCHMARK_KEY ?? '';
const url = process.env.PROOFBENCH_BENCHMARK_DATABASE_URL;
if (Buffer.byteLength(key) < 32 || !url) throw new Error('Benchmark key and database URL are required.');
// Supabase's pooler uses its project CA. Keep certificate and hostname verification enabled.
const ca = readFileSync(new URL('./supabase-pooler-ca.pem', import.meta.url), 'utf8');
const sql = postgres(url, {
  max: 1, prepare: false, connect_timeout: 10, idle_timeout: 10,
  ssl: { ca, rejectUnauthorized: true },
});
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const expected = createHash('sha256').update(key).digest();
const started = Date.now();
let busy = false;

function authorized(value: string | undefined) {
  if (!value?.startsWith('Bearer ')) return false;
  const actual = createHash('sha256').update(value.slice(7)).digest();
  return timingSafeEqual(actual, expected);
}

const server = createServer(async (request, response) => {
  const reply = (status: number, data: unknown) => {
    response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(JSON.stringify(data));
  };
  if (request.method === 'GET' && request.url === '/health') return reply(200, { ready: true, uptimeMs: Date.now() - started });
  if (!authorized(request.headers.authorization)) return reply(401, { error: 'Unauthorized' });
  if (request.method !== 'POST' || !['/benchmark/run', '/benchmark/reopen'].includes(request.url ?? '')) {
    return reply(404, { error: 'Not found' });
  }
  if (busy) return reply(503, { error: 'Benchmark already running' });
  busy = true;
  let stage = 'read-persisted-evidence';
  try {
    const reopen = request.url === '/benchmark/reopen';
    let document: Buffer;
    let selfie: Buffer;
    if (reopen) {
      const [row] = await sql.unsafe<{ document: Buffer; selfie: Buffer; fingerprint: string }[]>(
        'select document, selfie, fingerprint from proofbench_benchmark.evidence where id = $1', ['synthetic-v1'],
      );
      if (!row || digest(Buffer.concat([row.document, row.selfie])) !== row.fingerprint) {
        return reply(409, { error: 'Stored synthetic evidence missing or changed' });
      }
      document = row.document;
      selfie = row.selfie;
    } else {
      stage = 'read-synthetic-fixtures';
      document = await readFile(new URL('../src/samples/avery-id.jpg', import.meta.url));
      selfie = await readFile(new URL('../src/samples/avery-selfie-v2.jpg', import.meta.url));
      const fingerprint = digest(Buffer.concat([document, selfie]));
      stage = 'write-synthetic-evidence';
      await sql.unsafe(
        'insert into proofbench_benchmark.evidence (id, document, selfie, fingerprint) values ($1,$2,$3,$4) on conflict (id) do update set document=excluded.document, selfie=excluded.selfie, fingerprint=excluded.fingerprint',
        ['synthetic-v1', document, selfie, fingerprint],
      );
    }
    stage = 'load-ocr';
    const { readImage } = await import('./ocr.ts');
    const runs = [];
    for (const kind of ['initial', 'secondary']) {
      stage = kind + '-ocr';
      const before = Date.now();
      const result = await readImage(document, { name: 'Avery Morgan', birth: '1990-04-12' });
      runs.push({ kind, elapsedMs: Date.now() - before, hasText: Boolean(result.text), fieldCount: Object.keys(result.fields).length });
    }
    reply(200, { synthetic: true, reopened: reopen, fingerprint: digest(Buffer.concat([document, selfie])),
      uptimeMs: Date.now() - started, peakRssKiB: process.resourceUsage().maxRSS, runs });
  } catch (error) {
    // Do not log messages, URLs, query parameters, or credentials.
    const rawCode = (error as { code?: unknown } | null)?.code;
    const code = typeof rawCode === 'string' && /^[A-Z0-9_]{2,64}$/.test(rawCode) ? rawCode : 'unknown';
    console.error('Benchmark diagnostic:', JSON.stringify({ stage, code }));
    reply(503, { error: 'Benchmark failed' });
  } finally {
    busy = false;
  }
});
server.listen(Number(process.env.PORT ?? 4175), '0.0.0.0', () => {
  // Keep the bearer secret inside Render during the startup probe.
  const address = server.address();
  if (!address || typeof address === 'string') return;
  const call = (path: string) => fetch('http://127.0.0.1:' + address.port + path, {
    method: 'POST', headers: { authorization: 'Bearer ' + key },
  });
  void (async () => {
    let result = await call('/benchmark/reopen');
    let mode = 'reopen';
    if (result.status === 409) {
      mode = 'initial';
      result = await call('/benchmark/run');
    }
    if (!result.ok) throw new Error('Benchmark returned ' + result.status);
    console.log('Synthetic hosting benchmark:', JSON.stringify({ mode, ...await result.json() }));
  })().catch(error => console.error('Synthetic hosting benchmark failed:', error instanceof Error ? error.message : 'Unknown error'));
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => { void sql.end(); }));

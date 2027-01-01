import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import { documentImage } from './hosted-fixtures.ts';
import { createEvidenceStorage } from './hosted-storage.ts';
import { isPreset, isReference, isRevision, presets, signClaim, verifyClaim, type Preset } from './hosted-contract.ts';

const origin = process.env.RENDER_EXTERNAL_HOSTNAME
  ? 'https://' + process.env.RENDER_EXTERNAL_HOSTNAME
  : process.env.PROOFBENCH_PUBLIC_ORIGIN ?? '';
const returnUrl = process.env.PROOFBENCH_HOUSINGBRIDGE_RETURN_URL ?? '';
const database = process.env.PROOFBENCH_DATABASE_URL ?? '';
const serviceKey = process.env.PROOFBENCH_SERVICE_KEY ?? '';
const resultKey = process.env.PROOFBENCH_RESULT_SIGNING_KEY ?? '';
const ssoKey = process.env.PROOFBENCH_REVIEW_SSO_KEY ?? '';
if (!/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(origin) ||
    returnUrl !== 'https://housingbridge-staging.vercel.app/pilot/verification' || !database ||
    [serviceKey, resultKey, ssoKey].some(key => Buffer.byteLength(key) < 32) ||
    new Set([serviceKey, resultKey, ssoKey]).size !== 3) throw new Error('Hosted configuration is incomplete');
const ca = readFileSync(new URL('./supabase-pooler-ca.pem', import.meta.url), 'utf8');
const sharedCss = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const hostedCss = readFileSync(new URL('../src/hosted.css', import.meta.url), 'utf8');
const sql = postgres(database, { max: 2, prepare: false, connect_timeout: 10, ssl: { ca, rejectUnauthorized: true } });
function transaction<T>(work: (tx: typeof sql) => Promise<T>): Promise<T> {
  // postgres.js omits the callable signature from TransactionSql's declaration.
  return sql.begin(tx => work(tx as unknown as typeof sql)) as Promise<T>;
}
const storage = createEvidenceStorage();
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const now = () => Math.floor(Date.now() / 1000);
const day = 86400;
type Check = { id: string; reference: string; revision: number; preset: Preset; status: string; approved_at: Date | null };

class Failure extends Error { status: number; constructor(status: number) { super('Request rejected'); this.status = status; } }
async function body(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Failure(415);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new Failure(413);
    chunks.push(Buffer.from(chunk));
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new Failure(400); }
}
function cookie(req: IncomingMessage, name: string) {
  return req.headers.cookie?.split(/;\s*/).find(value => value.startsWith(name + '='))?.slice(name.length + 1) ?? '';
}
function setCookie(res: ServerResponse, name: string, value: string, seconds: number) {
  res.setHeader('Set-Cookie', `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`);
}
function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function html(res: ServerResponse, title: string, content: string, entry = false) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Proofbench</title><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/hosted.css"><script src="/client.js" defer></script><header class="site-header"><div class="header-inner"><a class="brand" href="/"><span class="brand-icon" aria-hidden="true"></span>Proofbench</a><span class="environment"><span aria-hidden="true"></span>Synthetic staging</span></div></header><main class="shell hosted${entry ? ' hosted-entry' : ''}"><div class="hosted-context"><p class="hosted-caption">Identity verification sandbox</p><h1>${title}</h1><p>Use fictional details and synthetic evidence only.</p></div><section class="panel hosted-panel">${content}<p id="message" role="status"></p></section></main>`);
}
async function reviewer(req: IncomingMessage) {
  const token = cookie(req, 'pb_review');
  if (!token) throw new Failure(401);
  const [row] = await sql`select reviewer from proofbench_hosted.review_sessions where digest=${digest(token)} and expires_at > now()`;
  if (!row) throw new Failure(401);
  return String(row.reviewer);
}
async function applicant(req: IncomingMessage) {
  const token = cookie(req, 'pb_apply');
  if (!token) throw new Failure(401);
  const [row] = await sql`select c.* from proofbench_hosted.tokens t join proofbench_hosted.checks c on c.id=t.check_id
    where t.digest=${digest(token)} and t.kind='applicant' and t.expires_at > now() and t.used_at is null`;
  if (!row) throw new Failure(401);
  return row as unknown as Check;
}
async function latest(reference: string, revision: number) {
  const [row] = await sql<Check[]>`select * from proofbench_hosted.checks where reference=${reference} and revision=${revision} order by created_at desc,id desc limit 1`;
  return row;
}
function result(row: Check) {
  const approvedAt = row.approved_at ? Math.floor(new Date(row.approved_at).getTime() / 1000) : null;
  const validUntil = approvedAt === null ? null : approvedAt + 90 * day;
  const status = row.status === 'approved' && validUntil !== null && validUntil <= now() ? 'expired' : row.status;
  return { id: row.id, status, approvedAt, validUntil };
}
async function signed(row: Check) {
  const current = result(row);
  const issued = now();
  return signClaim(resultKey, 'pb-hosted-v1', { iss: origin, aud: 'housingbridge-staging', reference: row.reference,
    revision: row.revision, checkId: row.id, status: current.status, approvedAt: current.approvedAt,
    validUntil: current.validUntil, iat: issued, exp: issued + 300 });
}
async function issue(id: string) {
  const token = secret();
  await transaction(async tx => {
    await tx`update proofbench_hosted.tokens set used_at=now() where check_id=${id} and kind in ('invite','applicant') and used_at is null`;
    await tx`insert into proofbench_hosted.tokens(digest,check_id,kind,expires_at) values (${digest(token)},${id},'invite',now()+interval '15 minutes')`;
  });
  return origin + '/apply#' + token;
}
let processing = false;
async function ocr(bytes: Buffer, preset: Preset) {
  if (processing) throw new Failure(503);
  processing = true;
  try {
    const { readImage } = await import('./ocr.ts');
    return await readImage(bytes, presets[preset]);
  } finally { processing = false; }
}
async function cleanup() {
  const rows = await sql`select id from proofbench_hosted.checks where decided_at <= now()-interval '30 days' and evidence_deleted_at is null limit 20`;
  for (const row of rows) {
    try {
      await storage.remove(row.id);
      await sql`update proofbench_hosted.checks set document_path=null,selfie_path=null,initial_ocr=null,secondary_ocr=null,evidence_deleted_at=now() where id=${row.id}`;
    } catch { console.error('Evidence cleanup will retry'); }
  }
  await sql`update proofbench_hosted.checks set status='expired',decided_at=now(),evidence_deleted_at=now()
    where status in ('created','in_progress') and created_at < now()-interval '48 hours'`;
  await sql`update proofbench_hosted.checks set status='retry_required',decided_at=now()
    where status='processing' and created_at < now()-interval '1 hour'`;
  await sql`delete from proofbench_hosted.tokens where expires_at < now()`;
  await sql`delete from proofbench_hosted.review_sessions where expires_at < now()`;
  await sql`delete from proofbench_hosted.sso_nonces where expires_at < now()`;
  await transaction(async tx => {
    await tx`delete from proofbench_hosted.tokens where check_id in
      (select id from proofbench_hosted.checks where evidence_deleted_at is not null and decided_at < now()-interval '90 days')`;
    await tx`delete from proofbench_hosted.checks where evidence_deleted_at is not null and decided_at < now()-interval '90 days'`;
  });
}

const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  const path = (req.url ?? '').split('?')[0];
  try {
    if (req.method === 'GET' && path === '/health') return json(res, 200, { ready: true });
    if (req.method === 'GET' && path === '/') return html(res, 'Proofbench staging', `<p>Start or resume a synthetic check from HousingBridge.</p><a class="hosted-action" href="${returnUrl}">Open HousingBridge staging</a>`, true);
    if (path.startsWith('/v2/')) {
      const { timingSafeEqual } = await import('node:crypto');
      const authorization = req.headers.authorization ?? '';
      const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!timingSafeEqual(Buffer.from(digest(supplied)), Buffer.from(digest(serviceKey)))) throw new Failure(401);
      if (req.method !== 'POST') throw new Failure(405);
      const input = await body(req);
      if (!isReference(input.reference) || !isRevision(input.revision)) throw new Failure(400);
      const { reference, revision } = input;
      if (path === '/v2/status') {
        const row = await latest(reference, revision);
        return json(res, 200, { token: row ? await signed(row) : null });
      }
      if (path !== '/v2/start' || !isPreset(input.preset)) throw new Failure(400);
      const preset = input.preset;
      const row = await transaction(async tx => {
        await tx`select pg_advisory_xact_lock(hashtext(${reference}))`;
        const [current] = await tx<Check[]>`select * from proofbench_hosted.checks where reference=${reference} and revision=${revision} order by created_at desc,id desc limit 1`;
        if (current && current.preset !== preset) throw new Failure(409);
        if (current && !['retry_required','expired'].includes(result(current).status)) return current;
        const [created] = await tx<Check[]>`insert into proofbench_hosted.checks(id,reference,revision,preset,status)
          values (${randomUUID()},${reference},${revision},${preset},'created') returning *`;
        return created;
      });
      const status = result(row).status;
      const url = ['created','in_progress'].includes(status) ? await issue(row.id) : null;
      return json(res, 200, { token: await signed(row), url });
    }
    if (req.method === 'POST' && req.headers.origin !== origin) throw new Failure(403);
    if (req.method === 'GET' && path === '/client.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(`const token=location.hash.slice(1); if(token){history.replaceState(null,'',location.pathname); fetch(location.pathname==='/review'?'/browser/sso':'/browser/exchange',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})}).then(r=>{if(!r.ok)throw Error();location.reload()}).catch(()=>document.querySelector('#message').textContent='This link expired. Return to HousingBridge and try again.')} document.querySelectorAll('form').forEach(f=>f.addEventListener('submit',async e=>{e.preventDefault();try{const data=Object.fromEntries(new FormData(f));const r=await fetch(f.action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});if(!r.ok)throw Error();if(f.getAttribute('action')==='/browser/decision')location.assign('/review');else location.reload()}catch{document.querySelector('#message').textContent='Could not complete this step. Refresh and try again.'}}));`);
    }
    if (req.method === 'GET' && ['/styles.css','/hosted.css'].includes(path)) {
      res.writeHead(200, { 'Content-Type': 'text/css' });
      return res.end(path === '/styles.css' ? sharedCss : hostedCss);
    }
    if (req.method === 'POST' && path === '/browser/exchange') {
      const input = await body(req);
      if (typeof input.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.token)) throw new Failure(400);
      const session = secret();
      await transaction(async tx => {
        const [row] = await tx`update proofbench_hosted.tokens set used_at=now() where digest=${digest(input.token as string)}
          and kind='invite' and used_at is null and expires_at > now() returning check_id`;
        if (!row) throw new Failure(410);
        const [check] = await tx`update proofbench_hosted.checks set status='in_progress' where id=${row.check_id}
          and status in ('created','in_progress') and created_at > now()-interval '48 hours' returning id`;
        if (!check) throw new Failure(410);
        await tx`insert into proofbench_hosted.tokens(digest,check_id,kind,expires_at) values (${digest(session)},${check.id},'applicant',now()+interval '30 minutes')`;
      });
      setCookie(res, 'pb_apply', session, 1800);
      return json(res, 200, { ready: true });
    }
    if (req.method === 'GET' && path === '/apply') {
      if (!cookie(req, 'pb_apply')) return html(res, 'Open your verification link', `<p>Return to HousingBridge to start or resume your check.</p><a href="${returnUrl}">Open HousingBridge staging</a>`, true);
      let check: Check;
      try { check = await applicant(req); } catch (error) {
        if (!(error instanceof Failure) || error.status !== 401) throw error;
        setCookie(res, 'pb_apply', '', 0);
        return html(res, 'Open your verification link', `<p>Return to HousingBridge to start or resume your check.</p><a href="${returnUrl}">Open HousingBridge staging</a>`, true);
      }
      if (check.status !== 'in_progress') return html(res, 'Verification status', `<p>${result(check).status === 'needs_review' ? 'Your check is awaiting review.' : 'Return to HousingBridge to see your current verification status.'}</p><a href="${returnUrl}">Return to HousingBridge</a>`);
      return html(res, 'Submit synthetic identity evidence', `<p>For testing only. No real documents or photos are accepted.</p><form action="/browser/submit"><label>Document type <select name="type"><option value="state-id">State ID</option><option value="license">Driver’s license</option><option value="passport">Passport</option></select></label><p><label>Test evidence <select name="match"><option value="match">Matching name and birth date</option><option value="mismatch">Mismatched name</option></select></label></p><button>Submit sample evidence</button></form>`);
    }
    if (req.method === 'POST' && path === '/browser/submit') {
      const check = await applicant(req);
      const input = await body(req);
      if (!['state-id','license','passport'].includes(String(input.type)) || !['match','mismatch'].includes(String(input.match))) throw new Failure(400);
      // Claim the attempt before any external storage writes.
      const [claimed] = await sql`update proofbench_hosted.checks set status='processing',document_type=${String(input.type)}
        where id=${check.id} and status='in_progress' returning id`;
      if (!claimed) throw new Failure(409);
      try {
        const document = await documentImage(check.preset, String(input.type), input.match === 'mismatch');
        const selfie = await readFile(new URL('../src/samples/avery-selfie-v2.jpg', import.meta.url));
        const run = await ocr(document, check.preset);
        await storage.put(check.id, 'document', document);
        await storage.put(check.id, 'selfie', selfie);
        await sql`update proofbench_hosted.checks set status='needs_review',initial_ocr=${JSON.stringify(run)}::jsonb,
          document_path=${check.id + '/document.jpg'},selfie_path=${check.id + '/selfie.jpg'} where id=${check.id}`;
      } catch (error) {
        try { await storage.remove(check.id); } catch { console.error('Partial evidence cleanup required'); }
        await sql`update proofbench_hosted.checks set status='retry_required',decided_at=now() where id=${check.id}`;
        throw error;
      }
      return json(res, 200, { submitted: true });
    }
    if (req.method === 'POST' && path === '/browser/sso') {
      const input = await body(req);
      const claims = verifyClaim(ssoKey, 'hb-review-v1', input.token);
      if (!claims || claims.aud !== origin || !uuid(claims.sub) || typeof claims.nonce !== 'string' ||
          !/^[A-Za-z0-9_-]{43}$/.test(claims.nonce) || !Number.isSafeInteger(claims.iat) || !Number.isSafeInteger(claims.exp) ||
          Number(claims.iat) > now() || Number(claims.exp) <= now() || Number(claims.exp) - Number(claims.iat) > 60) throw new Failure(401);
      const token = secret();
      await transaction(async tx => {
        const [nonce] = await tx`insert into proofbench_hosted.sso_nonces(nonce,expires_at) values (${String(claims.nonce)},now()+interval '2 minutes') on conflict do nothing returning nonce`;
        if (!nonce) throw new Failure(409);
        await tx`insert into proofbench_hosted.review_sessions(digest,reviewer,expires_at) values (${digest(token)},${String(claims.sub)},now()+interval '1 hour')`;
      });
      setCookie(res, 'pb_review', token, 3600);
      return json(res, 200, { ready: true });
    }
    if (req.method === 'GET' && path === '/review') {
      if (!cookie(req, 'pb_review')) return html(res, 'Reviewer sign-in', `<p>Open the reviewer workspace from HousingBridge.</p><a href="${returnUrl}">Open HousingBridge staging</a>`, true);
      try { await reviewer(req); } catch (error) {
        if (!(error instanceof Failure) || error.status !== 401) throw error;
        setCookie(res, 'pb_review', '', 0);
        return html(res, 'Reviewer sign-in', `<p>Open the reviewer workspace from HousingBridge.</p><a href="${returnUrl}">Open HousingBridge staging</a>`, true);
      }
      const rows = await sql`select id,reference from proofbench_hosted.checks where status='needs_review' order by created_at limit 30`;
      const cards = rows.map(row => `<section><h2>Sample check</h2><p>${row.reference}</p><a href="/review/${row.id}">Review evidence</a></section>`).join('');
      return html(res, 'Review queue', cards || '<p>No checks are waiting.</p>');
    }
    const reviewRoute = /^\/review\/([a-f0-9-]{36})(?:\/(document|selfie))?$/.exec(path);
    if (req.method === 'GET' && reviewRoute && uuid(reviewRoute[1])) {
      await reviewer(req);
      const [,id,kind] = reviewRoute;
      const [row] = await sql`select id,reference,status,initial_ocr,secondary_ocr,evidence_deleted_at from proofbench_hosted.checks where id=${id}`;
      if (!row || row.evidence_deleted_at) throw new Failure(404);
      if (kind === 'document' || kind === 'selfie') {
        const bytes = await storage.get(id, kind);
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
        return res.end(bytes);
      }
      return html(res, 'Review sample evidence', `<p>Reference ${row.reference}</p><img alt="Synthetic document" src="/review/${id}/document"><img alt="Synthetic selfie" src="/review/${id}/selfie"><p>Initial OCR</p><pre>${escapeHtml(JSON.stringify(row.initial_ocr?.fields ?? []))}</pre><p>Secondary OCR ${row.secondary_ocr ? 'complete' : 'required'}</p><form action="/browser/recheck"><input type="hidden" name="id" value="${id}"><button>Run secondary OCR</button></form><form action="/browser/decision"><input type="hidden" name="id" value="${id}"><select name="decision"><option value="approved">Approve</option><option value="retry_required">Request retake</option></select><button>Record decision</button></form><a href="/review">Back to queue</a>`);
    }
    if (req.method === 'POST' && ['/browser/recheck','/browser/decision'].includes(path)) {
      const reviewerId = await reviewer(req);
      const input = await body(req);
      if (!uuid(input.id)) throw new Failure(400);
      const [row] = await sql<Check[]>`select * from proofbench_hosted.checks where id=${input.id} and status='needs_review'`;
      if (!row) throw new Failure(409);
      if (path === '/browser/recheck') {
        const run = await ocr(await storage.get(row.id, 'document'), row.preset);
        await sql`update proofbench_hosted.checks set secondary_ocr=${JSON.stringify(run)}::jsonb where id=${row.id} and status='needs_review'`;
      } else {
        if (!['approved','retry_required'].includes(String(input.decision))) throw new Failure(400);
        const [updated] = await sql`update proofbench_hosted.checks set status=${String(input.decision)},decided_at=now(),
          approved_at=case when ${String(input.decision)}='approved' then now() else null end,reviewer=${reviewerId}
          where id=${row.id} and status='needs_review' and secondary_ocr is not null
          and (${String(input.decision)}='retry_required' or
            (select bool_and(f->>'state'='match') and count(*)=2 from jsonb_array_elements(secondary_ocr->'fields') f)) returning id`;
        if (!updated) throw new Failure(409);
      }
      return json(res, 200, { saved: true });
    }
    throw new Failure(404);
  } catch (error) {
    if (error instanceof Failure) return json(res, error.status, { error: 'Request could not be completed' });
    console.error('Hosted request failed', error instanceof Error ? error.name : 'Unknown');
    return json(res, 503, { error: 'Service temporarily unavailable' });
  }
});
function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}
server.listen(Number(process.env.PORT ?? 4176), '0.0.0.0', () => {
  void cleanup().catch(() => console.error('Scheduled cleanup unavailable'));
});
setInterval(() => { void cleanup().catch(() => console.error('Scheduled cleanup unavailable')); }, 3600000).unref();
for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => server.close(() => { void sql.end(); }));

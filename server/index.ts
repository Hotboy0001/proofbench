import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { openBank, RequestError, operatorSeconds, applicantSeconds } from './bank.ts';
import { readImage } from './ocr.ts';
import { normalizeDate, normalizeName } from '../src/verification.js';
import { areaKeys, validArea, type Area, type Regions } from '../src/document-ocr.js';
import { signSandboxResult } from './result-token.ts';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const port = Number(process.env.PROOFBENCH_PORT || 4174);
const host = '127.0.0.1';
const origins = new Set(['http://' + host + ':' + port, 'http://localhost:' + port]);
const operatorCookie = 'pb_operator';
const applicantCookie = 'pb_applicant';
const maxPhotoBytes = 4 * 1024 * 1024;
const maxSubmissionBytes = 12 * 1024 * 1024;
const shared = process.env.PROOFBENCH_DB === 'memory://' ? 'memory://' : resolve('.proofbench/postgres');
if (shared !== 'memory://') await mkdir(resolve(shared, '..'), { recursive: true });
const keys: [string, string] = [
  process.env.PROOFBENCH_JUNIPER_KEY || randomBytes(24).toString('base64url'),
  process.env.PROOFBENCH_NORTHSTAR_KEY || randomBytes(24).toString('base64url'),
];
const bank = await openBank(shared, keys);
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json', '.jpg': 'image/jpeg', '.wasm': 'application/wasm',
};
const policy = [
  "default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self'",
  "img-src 'self' data: blob:", "media-src 'self' blob:", "connect-src 'self'",
  "worker-src 'self'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');
const validId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const cropWorkerPolicy = [
  "default-src 'none'",
  // OpenCV's Emscripten bindings generate code inside this dedicated worker.
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'",
  "connect-src 'none'",
  "worker-src 'none'",
].join('; ');
const activeWrites = new Set<string>();
let queuedOcr = 0;

function json(response: ServerResponse, code: number, body: unknown) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function cookie(request: IncomingMessage, name: string) {
  const prefix = name + '=';
  return request.headers.cookie?.split(/;\s*/).find((entry) => entry.startsWith(prefix))?.slice(prefix.length) || '';
}

function setCookie(response: ServerResponse, name: string, token: string, path: string, ttl: number) {
  response.setHeader('Set-Cookie', name + '=' + token + '; Path=' + path + '; Max-Age=' + ttl + '; HttpOnly; SameSite=Strict');
}

async function body(request: IncomingMessage, limit = 8192): Promise<Record<string, unknown>> {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new RequestError(415, 'Send application/json.');
  }
  if (Number(request.headers['content-length']) > limit) throw new RequestError(413, 'Request is too large.');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw new RequestError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error();
    return input as Record<string, unknown>;
  } catch {
    throw new RequestError(400, 'Send a JSON object.');
  }
}

function required(value: unknown, maximum: number, name: string) {
  if (typeof value === 'string' && value.trim().length > 0 && value.length <= maximum) return value.trim();
  throw new RequestError(400, 'Provide ' + name + ' of at most ' + maximum + ' characters.');
}

async function photo(value: unknown, name: string) {
  const data = required(value, Math.ceil(maxPhotoBytes / 3) * 4 + 23, name);
  if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new RequestError(400, 'Choose a valid JPEG for ' + name + '.');
  }
  const bytes = Buffer.from(data.slice(23), 'base64');
  if (bytes.length > maxPhotoBytes) throw new RequestError(413, 'Photo is too large.');
  try {
    const image = sharp(bytes, { limitInputPixels: 4_000_000, failOn: 'error' });
    const meta = await image.metadata();
    if (meta.format !== 'jpeg' || !meta.width || !meta.height || Math.max(meta.width, meta.height) > 2000) throw new Error();
    return await image.rotate().jpeg({ quality: 94 }).toBuffer();
  } catch {
    throw new RequestError(400, 'Unable to decode ' + name + '.');
  }
}

function reportedFace(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const { state, detail } = value as Record<string, unknown>;
  if (typeof state !== 'string' || !['match','different','unreadable'].includes(state)) return null;
  if (typeof detail !== 'string' || detail.length > 180) return null;
  return { state, detail };
}

function parseRegions(value: unknown): Regions {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new RequestError(400, 'Provide valid ID field areas.');
  }
  const input = value as Record<string, unknown>;
  const regions: Regions = {};
  for (const key of areaKeys) {
    if (input[key] === undefined) continue;
    const area = input[key] as Area;
    if (!validArea(area)) throw new RequestError(400, 'An ID field area is outside the photo or too small.');
    const { left, top, right, bottom } = area;
    regions[key] = { left, top, right, bottom };
  }
  if (input.dateOrder !== undefined) {
    const order = input.dateOrder;
    if (!regions.birth || (order !== 'auto' && order !== 'mdy' && order !== 'dmy')) {
      throw new RequestError(400, 'Choose a valid order for the marked date.');
    }
    regions.dateOrder = order;
  }
  return regions;
}

async function withOcr(input: Uint8Array, details: {name: string; birth: string}, regions: Regions) {
  if (queuedOcr >= 4) throw new RequestError(503, 'OCR is busy. Try again in a moment.');
  queuedOcr += 1;
  try {
    return await readImage(input, details, regions);
  } catch {
    throw new RequestError(503, 'OCR could not complete. Try again.');
  } finally {
    queuedOcr -= 1;
  }
}

const barcodeKeys = new Set(['full_name','date_of_birth','document_number','address_line_1','city','issuing_state','postal_code','country','expiration_date','issue_date']);

function reportedBarcode(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const fields: Record<string, {value: string; source: string}> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!barcodeKeys.has(key)) continue;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const field = item as Record<string, unknown>;
    if (typeof field.value !== 'string') continue;
    const cleaned = field.value.trim();
    if (cleaned && cleaned.length <= 160 && !/[\x00-\x1f\x7f]/.test(cleaned)) {
      fields[key] = { value: cleaned, source: 'browser_reported_barcode' };
    }
  }
  return fields;
}

async function applicantApi(request: IncomingMessage, response: ServerResponse, id: string, action: string) {
  const token = cookie(request, applicantCookie);
  if (action === 'exchange' && request.method === 'POST') {
    const input = await body(request);
    const next = await bank.exchange(id, required(input.token, 80, 'the invitation token'));
    setCookie(response, applicantCookie, next, '/api/applicant/' + id, applicantSeconds);
    json(response, 200, { ready: true });
    return;
  }
  const scope = await bank.applicant(id, token);
  if (!action && request.method === 'GET') {
    json(response, 200, scope);
    return;
  }
  if (action !== 'submission' || request.method !== 'POST') throw new RequestError(404, 'Route not found.');
  if (scope.submitted_at || activeWrites.has(id)) throw new RequestError(409, 'This check already has a submission.');
  activeWrites.add(id);
  try {
    const input = await body(request, maxSubmissionBytes);
    if (input.syntheticAcknowledged !== true) throw new RequestError(400, 'Confirm that all evidence is synthetic.');
    const name = required(input.name, 100, 'a full name');
    const birth = required(input.birth, 10, 'a date of birth');
    if (!normalizeName(name) || normalizeDate(birth) !== birth || birth > new Date().toISOString().slice(0,10)) {
      throw new RequestError(400, 'Enter a valid name and date of birth.');
    }
    const [document, documentBack, selfie] = await Promise.all([
      photo(input.document, 'the ID photo'),
      input.document_back ? photo(input.document_back, 'the back of the ID') : Promise.resolve(null),
      photo(input.selfie, 'the selfie'),
    ]);
    const regions = parseRegions(input.regions);
    const ocrRun = await withOcr(document, { name, birth }, regions);
    const barcode = documentBack ? reportedBarcode(input.barcode) : {};
    const run = { ...ocrRun, reportedBarcode: barcode };
    const face = reportedFace(input.face);
    await bank.submit(id, token, {
      full_name: name, birth_date: birth, document_photo: document, document_back_photo: documentBack,
      selfie_photo: selfie, client_face: face, ocr_regions: regions,
    }, run);
    json(response, 201, { ...run, face, status: 'needs_review' });
  } finally {
    activeWrites.delete(id);
  }
}

async function api(request: IncomingMessage, response: ServerResponse, path: string, origin: string) {
  if (request.method !== 'GET' && request.headers.origin && request.headers.origin !== origin) {
    throw new RequestError(403, 'This request must come from the Proofbench origin.');
  }
  if (path === '/api/operator' && request.method === 'POST') {
    const { key } = await body(request);
    const { tenant, token } = await bank.login(required(key, 200, 'an operator key'));
    setCookie(response, operatorCookie, token, '/', operatorSeconds);
    json(response, 200, tenant);
    return;
  }
  if (path === '/api/operator/logout' && request.method === 'POST') {
    if (cookie(request, operatorCookie)) await bank.logout(cookie(request, operatorCookie));
    setCookie(response, operatorCookie, '', '/', 0);
    json(response, 200, { signed_out: true });
    return;
  }

  const applicant = path.match(/^\/api\/applicant\/([a-f0-9-]{36})(?:\/(exchange|submission))?$/);
  if (applicant) {
    if (!validId.test(applicant[1])) throw new RequestError(404, 'Route not found.');
    await applicantApi(request, response, applicant[1], applicant[2] || '');
    return;
  }

  const authorization = request.headers.authorization;
  if (authorization && !authorization.startsWith('Bearer ')) throw new RequestError(401, 'Use a bearer operator key.');
  const tenant = await bank.operator(cookie(request, operatorCookie), authorization?.slice(7) || '');
  if (path === '/api/operator' && request.method === 'GET') {
    json(response, 200, tenant);
    return;
  }
  if (path === '/v1/checks' && request.method === 'GET') {
    json(response, 200, { checks: await bank.list(tenant.id) });
    return;
  }
  if (path === '/v1/checks' && request.method === 'POST') {
    const input = await body(request);
    const key = required(request.headers['idempotency-key'], 128, 'an Idempotency-Key header');
    const reference = required(input.customer_reference, 80, 'a synthetic reference');
    const result = await bank.create(tenant.id, reference, key);
    json(response, result.created ? 201 : 200, result.check);
    return;
  }

  const resultRoute = path.match(/^\/v1\/checks\/by-reference\/([a-zA-Z0-9_-]{1,80})\/result$/);
  if (resultRoute && request.method === 'GET') {
    const key = process.env.PROOFBENCH_RESULT_SIGNING_KEY;
    if (!key || Buffer.byteLength(key) < 32 || !process.env.PROOFBENCH_RESULT_TENANT_ID ||
        tenant.id !== process.env.PROOFBENCH_RESULT_TENANT_ID) {
      throw new RequestError(503, 'Signed results are unavailable for this tenant.');
    }
    const check = await bank.latestStatus(tenant.id, resultRoute[1]);
    json(response, 200, { token: signSandboxResult(key, resultRoute[1], check) });
    return;
  }

  const referenceRoute = path.match(/^\/v1\/checks\/by-reference\/([a-zA-Z0-9_-]{1,80})$/);
  if (referenceRoute && request.method === 'GET') {
    json(response, 200, await bank.latestStatus(tenant.id, referenceRoute[1]));
    return;
  }

  const route = path.match(/^\/v1\/checks\/([a-f0-9-]{36})(?:\/(invitation|rechecks|face-rechecks|review|photo\/document|photo\/document-back|photo\/selfie))?$/);
  if (!route) throw new RequestError(404, 'Route not found.');
  const [,id, action] = route;
  if (!validId.test(id)) throw new RequestError(404, 'Route not found.');
  if (!action && request.method === 'GET') {
    json(response, 200, await bank.detail(tenant.id,id));
    return;
  }
  if (action === 'invitation' && request.method === 'POST') {
    const { token, expires_at } = await bank.invite(tenant.id,id);
    json(response, 201, { url: origin + '/apply?check=' + id + '#' + token, expires_at });
    return;
  }
  if ((action === 'photo/document' || action === 'photo/document-back' || action === 'photo/selfie') && request.method === 'GET') {
    const row = await bank.evidence(tenant.id,id);
    const photo = action === 'photo/document' ? row.document_photo : action === 'photo/document-back' ? row.document_back_photo : row.selfie_photo;
    if (!photo) throw new RequestError(404, 'No back-of-ID photo was submitted.');
    response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    response.end(Buffer.from(photo));
    return;
  }
  if (action === 'rechecks' && request.method === 'POST') {
    const evidence = await bank.evidence(tenant.id,id);
    const run = await withOcr(evidence.document_photo, { name: evidence.full_name, birth: evidence.birth_date }, evidence.ocr_regions);
    json(response, 201, await bank.recheck(tenant.id,id,run));
    return;
  }
  if (action === 'face-rechecks' && request.method === 'POST') {
    const input = await body(request);
    const face = reportedFace(input.face);
    if (!face) throw new RequestError(400, 'A browser face result is required.');
    json(response,201,await bank.saveFaceRecheck(tenant.id,id,face));
    return;
  }
  if (action === 'review' && request.method === 'POST') {
    const input = await body(request);
    const decision = required(input.decision, 20, 'a review decision');
    if (decision !== 'reviewed' && decision !== 'approved' && decision !== 'retry_required') throw new RequestError(400, 'Choose a valid review decision.');
    await bank.review(tenant.id,id,decision,required(input.note,500,'a review note'));
    json(response, 200, await bank.detail(tenant.id,id));
    return;
  }
  throw new RequestError(405, 'Method not allowed.');
}

async function serve(request: IncomingMessage, response: ServerResponse) {
  response.setHeader('Content-Security-Policy', policy);
  response.setHeader('Permissions-Policy', 'camera=(self), microphone=()');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');

  const origin = 'http://' + request.headers.host;
  if (!origins.has(origin)) throw new RequestError(403, 'Use the local Proofbench address.');
  const url = new URL(request.url || '/', origin);
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/v1/')) {
    await api(request,response,url.pathname,origin);
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') throw new RequestError(405, 'Method not allowed.');

  const aliases: Record<string,string> = { '/':'/index.html', '/apply':'/index.html', '/dashboard':'/dashboard.html' };
  const pathname = aliases[url.pathname] || decodeURIComponent(url.pathname);
  const path = resolve(dist, '.' + pathname);
  const location = relative(dist, path);
  if (isAbsolute(location) || location.startsWith('..')) throw new RequestError(404, 'Page not found.');
  if (pathname === '/card-crop-worker.js') response.setHeader('Content-Security-Policy', cropWorkerPolicy);
  const file = await stat(path).catch(() => undefined);
  if (!file?.isFile()) throw new RequestError(404, 'Page not found.');

  response.writeHead(200, {
    'Content-Type': types[extname(path)] || 'application/octet-stream',
    'Content-Length': file.size,
    'Cache-Control': extname(path) === '.html' ? 'no-cache'
      : /\.[a-f0-9]{8,}\./i.test(pathname) ? 'public, max-age=31536000, immutable'
      : 'public, max-age=86400',
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = createReadStream(path);
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}

const server = createServer((request, response) => {
  void serve(request, response).catch((error: unknown) => {
    if (error instanceof RequestError) {
      json(response,error.status,{error: error.message});
      return;
    }
    const category = error instanceof Error ? error.name : 'UnknownError';
    console.error('Request failed:', category);
    json(response,500,{error:'Proofbench could not complete this request.'});
  });
});
server.listen(port, host, () => {
  console.log('Proofbench sandbox · http://' + host + ':' + port + '/dashboard');
  if (!process.env.PROOFBENCH_JUNIPER_KEY) console.log('Juniper Studio operator key · ' + keys[0]);
  if (!process.env.PROOFBENCH_NORTHSTAR_KEY) console.log('Northstar Market operator key · ' + keys[1]);
});
for (const signal of ['SIGINT','SIGTERM']) {
  process.once(signal, () => server.close(() => { void bank.close(); }));
}

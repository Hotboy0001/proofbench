import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import type { Regions } from '../src/document-ocr.js';

const minute = 60_000;
const checkLifetime = 48 * 60 * minute;
const applicantLifetime = 30 * minute;
export const operatorSeconds = 8 * 60 * 60;
export const applicantSeconds = applicantLifetime / 1000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

export class RequestError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Check = {
  id: string;
  customer_reference: string;
  status: string;
  created_at: string;
  expires_at: string;
};
type Evidence = {
  full_name: string;
  birth_date: string;
  document_photo: Uint8Array;
  document_back_photo: Uint8Array | null;
  selfie_photo: Uint8Array;
  client_face: unknown;
  ocr_regions: Regions;
  submitted_at: string;
};
type CheckView = Check & { submitted_at: string | null; fields: unknown; client_face: unknown };
type Login = { id: string; name: string };
type Run = { text: string; fields: unknown; structured?: unknown; reportedBarcode?: unknown };

const checkSummary = 'id, customer_reference, status, created_at, expires_at';
const expirable = "status IN ('created','in_progress')";
const expireStatement = "UPDATE checks SET status = 'expired' WHERE " + expirable + ' AND expires_at <= now()';

export async function openBank(dataDir: string, seedKeys: [string, string]) {
  const db = await PGlite.create({ dataDir });
  await db.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
  for (const [index, tenant] of [['juniper','Juniper Studio'], ['northstar','Northstar Market']].entries()) {
    await db.query(
      'INSERT INTO tenants (id,name,operator_key_hash) VALUES ($1,$2,$3) ON CONFLICT (id) DO UPDATE SET operator_key_hash = EXCLUDED.operator_key_hash',
      [...tenant, hash(seedKeys[index])],
    );
  }

  return {
    close: () => db.close(),

    async login(key: string) {
      return db.transaction(async (tx) => {
        const [tenant] = (await tx.query<Login>('SELECT id,name FROM tenants WHERE operator_key_hash = $1', [hash(key)])).rows;
        if (!tenant) throw new RequestError(401, 'The operator key is invalid.');
        const token = secret();
        await tx.query(
          'INSERT INTO operator_sessions (token_hash,tenant_id,expires_at) VALUES ($1,$2,$3)',
          [hash(token), tenant.id, new Date(Date.now() + operatorSeconds * 1000)],
        );
        return { tenant, token };
      });
    },

    async operator(cookie: string, bearer: string) {
      const [tenant] = bearer
        ? (await db.query<Login>('SELECT id,name FROM tenants WHERE operator_key_hash = $1', [hash(bearer)])).rows
        : (await db.query<Login>(
          'SELECT t.id,t.name FROM tenants t JOIN operator_sessions s ON s.tenant_id = t.id WHERE s.token_hash = $1 AND s.expires_at > now()',
          [hash(cookie)],
        )).rows;
      if (!tenant) throw new RequestError(401, 'An operator session is required.');
      return tenant;
    },

    async logout(cookie: string) {
      await db.query('DELETE FROM operator_sessions WHERE token_hash = $1', [hash(cookie)]);
    },

    async list(tenant: string) {
      await db.query(expireStatement + ' AND tenant_id = $1', [tenant]);
      return (await db.query<Check>(
        'SELECT ' + checkSummary + ' FROM checks WHERE tenant_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100',
        [tenant],
      )).rows;
    },

    async create(tenant: string, reference: string, idempotency: string) {
      return db.transaction(async (tx) => {
        const inserted = (await tx.query<Check>(
          'INSERT INTO checks (id,tenant_id,customer_reference,idempotency_key,status,expires_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING ' + checkSummary,
          [randomUUID(), tenant, reference, idempotency, 'created', new Date(Date.now() + checkLifetime)],
        )).rows[0];
        if (inserted) return { check: inserted, created: true };
        const [existing] = (await tx.query<Check>(
          'SELECT ' + checkSummary + ' FROM checks WHERE tenant_id = $1 AND idempotency_key = $2',
          [tenant, idempotency],
        )).rows;
        if (existing.customer_reference !== reference) throw new RequestError(409, 'This idempotency key belongs to a different request.');
        return { check: existing, created: false };
      });
    },

    async latestStatus(tenant: string, reference: string) {
      await db.query(expireStatement + ' AND tenant_id = $1 AND customer_reference = $2', [tenant, reference]);
      const [check] = (await db.query<Pick<Check, 'id' | 'status'>>(
        'SELECT id,status FROM checks WHERE tenant_id = $1 AND customer_reference = $2 ORDER BY created_at DESC,id DESC LIMIT 1',
        [tenant, reference],
      )).rows;
      if (!check) throw new RequestError(404, 'Check not found.');
      return check;
    },

    async detail(tenant: string, id: string) {
      await db.query(expireStatement + ' AND tenant_id = $1 AND id = $2', [tenant,id]);
      const [check] = (await db.query<Check>(
        'SELECT ' + checkSummary + ' FROM checks WHERE tenant_id = $1 AND id = $2', [tenant,id],
      )).rows;
      if (!check) throw new RequestError(404, 'Check not found.');
      const [details] = (await db.query(
        'SELECT full_name,birth_date,submitted_at,client_face,ocr_regions FROM evidence WHERE check_id = $1', [id],
      )).rows;
      const runs = (await db.query(
        'SELECT kind,extracted_text,fields,structured,reported_barcode,created_at FROM ocr_runs WHERE check_id = $1 ORDER BY created_at,id', [id],
      )).rows;
      const face_runs = (await db.query('SELECT result,created_at FROM face_runs WHERE check_id = $1 ORDER BY created_at,id',[id])).rows;
      const [review] = (await db.query('SELECT decision,note,created_at FROM reviews WHERE check_id = $1',[id])).rows;
      return { ...check, details: details || null, runs, face_runs, review: review || null };
    },

    async invite(tenant: string, id: string) {
      return db.transaction(async (tx) => {
        const [check] = (await tx.query<{status: string; expires_at: Date}>(
          'SELECT status,expires_at FROM checks WHERE tenant_id = $1 AND id = $2 FOR UPDATE',[tenant,id],
        )).rows;
        if (!check) throw new RequestError(404, 'Check not found.');
        const expires = Math.min(+new Date(check.expires_at), Date.now() + 60 * minute);
        if (check.status !== 'created' || expires <= Date.now()) {
          throw new RequestError(409, 'This check is no longer eligible for an invitation.');
        }
        const token = secret();
        await tx.query(
          'INSERT INTO invitations (check_id,token_hash,expires_at) VALUES ($1,$2,$3) ON CONFLICT (check_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, expires_at = EXCLUDED.expires_at WHERE invitations.consumed_at IS NULL',
          [id,hash(token),new Date(expires)],
        );
        return { token, expires_at: new Date(expires) };
      });
    },

    async exchange(id: string, invitation: string) {
      return db.transaction(async (tx) => {
        const [check] = (await tx.query<{expires_at: Date}>(
          "SELECT expires_at FROM checks WHERE id = $1 AND status = 'created' AND expires_at > now() FOR UPDATE", [id],
        )).rows;
        if (!check) throw new RequestError(410, 'This invitation expired or has already been used.');
        const [claimed] = (await tx.query(
          'UPDATE invitations SET consumed_at = now() WHERE check_id = $1 AND token_hash = $2 AND expires_at > now() AND consumed_at IS NULL RETURNING check_id',
          [id,hash(invitation)],
        )).rows;
        if (!claimed) throw new RequestError(410, 'This invitation expired or has already been used.');
        const token = secret();
        const expiry = new Date(Math.min(+new Date(check.expires_at), Date.now() + applicantLifetime));
        await tx.query('INSERT INTO applicant_sessions (check_id,token_hash,expires_at) VALUES ($1,$2,$3)', [id,hash(token),expiry]);
        await tx.query("UPDATE checks SET status = 'in_progress' WHERE id = $1", [id]);
        return token;
      });
    },

    async applicant(id: string, token: string) {
      const [check] = (await db.query<CheckView>(
        'SELECT c.id,c.status,c.created_at,c.expires_at,e.submitted_at,e.client_face,r.fields,r.extracted_text FROM checks c JOIN applicant_sessions s ON c.id = s.check_id LEFT JOIN evidence e ON c.id = e.check_id LEFT JOIN ocr_runs r ON r.check_id = c.id AND r.kind = $3 WHERE c.id = $1 AND s.token_hash = $2 AND s.expires_at > now()',
        [id,hash(token),'initial'],
      )).rows;
      if (!check) throw new RequestError(401, 'This applicant session has expired. Contact the business for help.');
      return check;
    },

    async submit(id: string, token: string, evidence: Omit<Evidence, 'submitted_at'>, run: Run) {
      return db.transaction(async (tx) => {
        const [scope] = (await tx.query<{status: string}>(
          'SELECT c.status FROM checks c JOIN applicant_sessions s ON c.id = s.check_id WHERE c.id = $1 AND s.token_hash = $2 AND s.expires_at > now() AND c.expires_at > now() FOR UPDATE OF c',
          [id,hash(token)],
        )).rows;
        if (!scope) throw new RequestError(401, 'This applicant session has expired.');
        if (scope.status !== 'in_progress') throw new RequestError(409, 'This check already has a saved submission.');
        await tx.query(
          'INSERT INTO evidence (check_id,full_name,birth_date,document_photo,document_back_photo,selfie_photo,client_face,ocr_regions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
          [id,evidence.full_name,evidence.birth_date,evidence.document_photo,evidence.document_back_photo,evidence.selfie_photo,JSON.stringify(evidence.client_face),JSON.stringify(evidence.ocr_regions)],
        );
        await tx.query(
          'INSERT INTO ocr_runs (id,check_id,kind,extracted_text,fields,structured,reported_barcode) VALUES ($1,$2,$3,$4,$5,$6,$7)',
          [randomUUID(),id,'initial',run.text,JSON.stringify(run.fields),JSON.stringify(run.structured || {}),JSON.stringify(run.reportedBarcode || {})],
        );
        await tx.query("UPDATE checks SET status = 'needs_review' WHERE id = $1",[id]);
        return run;
      });
    },

    async evidence(tenant: string, id: string) {
      const [row] = (await db.query<Evidence>(
        'SELECT e.* FROM evidence e JOIN checks c ON c.id = e.check_id WHERE c.tenant_id = $1 AND c.id = $2',
        [tenant,id],
      )).rows;
      if (!row) throw new RequestError(404, 'Evidence not found.');
      return row;
    },

    async recheck(tenant: string, id: string, run: Run) {
      const [row] = (await db.query(
        'INSERT INTO ocr_runs (id,check_id,kind,extracted_text,fields,structured) SELECT $1,c.id,$4,$5,$6,$7 FROM checks c JOIN evidence e ON c.id = e.check_id WHERE c.tenant_id = $2 AND c.id = $3 RETURNING kind,extracted_text,fields,structured,reported_barcode,created_at',
        [randomUUID(),tenant,id,'secondary',run.text,JSON.stringify(run.fields),JSON.stringify(run.structured || {})],
      )).rows;
      if (!row) throw new RequestError(404, 'Evidence not found.');
      return row;
    },

    async saveFaceRecheck(tenant: string, id: string, result: { state: string; detail: string }) {
      const [row] = (await db.query(
        'INSERT INTO face_runs (id,check_id,result) SELECT $1,c.id,$4 FROM checks c JOIN evidence e ON c.id = e.check_id WHERE c.tenant_id = $2 AND c.id = $3 RETURNING result,created_at',
        [randomUUID(),tenant,id,JSON.stringify(result)],
      )).rows;
      if (!row) throw new RequestError(404, 'Evidence not found.');
      return row;
    },

    async review(tenant: string, id: string, decision: string, note: string) {
      return db.transaction(async (tx) => {
        const [check] = (await tx.query<{status: string}>(
          'SELECT status FROM checks WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenant,id],
        )).rows;
        if (!check) throw new RequestError(404, 'Check not found.');
        if (check.status !== 'needs_review') throw new RequestError(409, 'This check is not awaiting review.');
        const [secondary] = (await tx.query('SELECT id FROM ocr_runs WHERE check_id = $1 AND kind = $2 LIMIT 1',[id,'secondary'])).rows;
        if (!secondary) throw new RequestError(409, 'Run secondary OCR before recording a decision.');
        await tx.query('INSERT INTO reviews (check_id,decision,note) VALUES ($1,$2,$3)',[id,decision,note]);
        await tx.query('UPDATE checks SET status = $1 WHERE id = $2',[decision,id]);
      });
    },
  };
}

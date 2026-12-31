import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';

describe('hosted staging schema', () => {
  it('stores revision-bound attempts and single-use tokens', async () => {
    const db = await PGlite.create();
    try {
      const script = await readFile(new URL('../../server/hosted-schema.sql', import.meta.url), 'utf8');
      await db.exec(script.split('-- Create a private Storage bucket')[0]);
      const id = '12345678-1234-1234-1234-123456789abc';
      await db.query("insert into proofbench_hosted.checks(id,reference,revision,preset,status) values ($1,$2,1,'avery','created')", [id, 'hb-' + id]);
      await db.query("insert into proofbench_hosted.tokens(digest,check_id,kind,expires_at) values ('digest',$1,'invite',now()+interval '15 minutes')", [id]);
      const first = await db.query("update proofbench_hosted.tokens set used_at=now() where digest='digest' and used_at is null returning digest");
      const replay = await db.query("update proofbench_hosted.tokens set used_at=now() where digest='digest' and used_at is null returning digest");
      expect(first.rows).toHaveLength(1);
      expect(replay.rows).toHaveLength(0);
    } finally { await db.close(); }
  }, 30000);
  }, 120_000);

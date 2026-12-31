-- Apply once as administrator in the staging project. Provision a separate
-- login with USAGE on this schema and SELECT/INSERT/UPDATE/DELETE on its tables.
create schema proofbench_hosted;
revoke all on schema proofbench_hosted from public;
create table proofbench_hosted.checks (
  id uuid primary key, reference text not null, revision integer not null,
  preset text not null, status text not null, created_at timestamptz not null default now(),
  approved_at timestamptz, decided_at timestamptz, reviewer uuid,
  document_type text, document_path text, selfie_path text, initial_ocr jsonb,
  secondary_ocr jsonb, evidence_deleted_at timestamptz
);
create index on proofbench_hosted.checks(reference, revision, created_at desc);
create table proofbench_hosted.tokens (
  digest text primary key, check_id uuid not null references proofbench_hosted.checks(id),
  kind text not null, expires_at timestamptz not null, used_at timestamptz
);
create table proofbench_hosted.review_sessions (
  digest text primary key, reviewer uuid not null, expires_at timestamptz not null
);
create table proofbench_hosted.sso_nonces (nonce text primary key, expires_at timestamptz not null);
revoke all on all tables in schema proofbench_hosted from public;

-- Create a private Storage bucket named proofbench-synthetic-evidence.
-- Replace the UUID below with the dedicated Supabase Auth storage user's ID.
-- Grant that user only the following bucket access through Storage API.
-- create policy proofbench_storage on storage.objects for all to authenticated
-- using (bucket_id = 'proofbench-synthetic-evidence' and auth.uid() = 'REPLACE_UUID'::uuid)
-- with check (bucket_id = 'proofbench-synthetic-evidence' and auth.uid() = 'REPLACE_UUID'::uuid);

-- The result is a new password. Copy it directly into Render's secret URL.
-- Run this entire script once as the staging project administrator.
create function pg_temp.provision_proofbench_hosted() returns text language plpgsql as $$
declare password text := replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  execute format('create role proofbench_hosted_app login nosuperuser nocreatedb nocreaterole noinherit password %L', password);
  grant usage on schema proofbench_hosted to proofbench_hosted_app;
  grant select, insert, update, delete on all tables in schema proofbench_hosted to proofbench_hosted_app;
  return password;
end;
$$;
select pg_temp.provision_proofbench_hosted() as render_hosted_database_password;

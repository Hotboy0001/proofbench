-- Run once with an authorized migration role. No public API access is required.
create schema if not exists proofbench_benchmark;
revoke all on schema proofbench_benchmark from public;
create table if not exists proofbench_benchmark.evidence (
  id text primary key,
  document bytea not null,
  selfie bytea not null,
  fingerprint text not null
);
revoke all on proofbench_benchmark.evidence from public;
-- Grant USAGE on the schema and SELECT, INSERT, UPDATE on this table only
-- to the dedicated benchmark connection role. Remove the table after testing.

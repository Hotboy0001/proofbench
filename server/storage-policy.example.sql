-- Replace REPLACE_STORAGE_USER_UUID with the dedicated Auth user's UUID.
-- Run only after creating the private proofbench-synthetic-evidence bucket.
-- The placeholder deliberately fails UUID parsing until replaced.
create policy proofbench_evidence_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'proofbench-synthetic-evidence' and auth.uid() = 'REPLACE_STORAGE_USER_UUID'::uuid);
create policy proofbench_evidence_read on storage.objects for select to authenticated
  using (bucket_id = 'proofbench-synthetic-evidence' and auth.uid() = 'REPLACE_STORAGE_USER_UUID'::uuid);
create policy proofbench_evidence_delete on storage.objects for delete to authenticated
  using (bucket_id = 'proofbench-synthetic-evidence' and auth.uid() = 'REPLACE_STORAGE_USER_UUID'::uuid);

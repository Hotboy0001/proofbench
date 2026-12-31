# HousingBridge synthetic staging integration

The hosted application is separate from the benchmark and accepts only built-in
synthetic presets. It does not verify real identities or accept uploads. The
generated test documents have no authenticity or liveness guarantees.

## Provision staging

1. In the existing Supabase staging project, run `server/hosted-schema.sql` once
   as administrator. Copy the returned `render_hosted_database_password` directly
   into the secret connection URL. Never send it in chat. The session-pooler
   username is `proofbench_hosted_app.<project-ref>` and the port is 5432.
   Use the exact host shown in Supabase Connect. Keep TLS verification enabled.
2. Create a private bucket named `proofbench-synthetic-evidence`. Create a
   dedicated, confirmed Supabase Auth user for storage access. Use its UUID in
   separate INSERT, SELECT and DELETE policies on `storage.objects`, each limited
   to that bucket and `auth.uid()`. Use `server/storage-policy.example.sql` after
   replacing its UUID placeholder. Check that no other permissive policies grant
   wider access. Keep its email and password in Render secrets.
3. Configure the existing free Render service with start command
   `node server/hosted.ts`. Set `PROOFBENCH_PUBLIC_ORIGIN` to its exact HTTPS
   origin and `PROOFBENCH_HOUSINGBRIDGE_RETURN_URL` to the staging site's
   `/pilot/verification` URL. Set `PROOFBENCH_DATABASE_URL`,
   `PROOFBENCH_SUPABASE_URL`, `PROOFBENCH_SUPABASE_PUBLISHABLE_KEY`,
   `PROOFBENCH_STORAGE_USER_EMAIL`, `PROOFBENCH_STORAGE_USER_PASSWORD`.
4. Generate three independent random secrets (at least 32 bytes each) for
   `PROOFBENCH_SERVICE_KEY`, `PROOFBENCH_RESULT_SIGNING_KEY`, and
   `PROOFBENCH_REVIEW_SSO_KEY`. Set the corresponding server-only HousingBridge
   values as documented in its `docs/HOSTED_PROOFBENCH.md`. Never use a service-role key.
5. Deploy the matching branches only after the HousingBridge migration and
   environment are ready. Test sign-in, draft saving, start/resume, review,
   retake, approval, and simulated submission with synthetic presets.

Reviewers receive a single-use 60-second assertion from HousingBridge after
the existing reviewer allowlist check. Review sessions last up to one hour.
Evidence is deleted through the Storage API 30 days after a decision. Minimal
decision records are removed after 90 days. Cleanup runs on startup and hourly
while awake, with retries after failures. Free hosting pauses can delay deletion
until the service resumes. Disable the integration if retention cannot be met.

The benchmark service remains available by restoring its original start command.
Do not expose the local operator dashboard or configure real applicant data.

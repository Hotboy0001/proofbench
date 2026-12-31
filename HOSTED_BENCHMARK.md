# Synthetic hosting benchmark

The benchmark is a separate service. It accepts no uploads or applicant data and
does not expose the local operator dashboard. The Render blueprint explicitly
selects the free plan. Do not deploy the local `npm start` server publicly.

1. Have an authorized database administrator apply `server/benchmark.sql` in
   the existing staging database. Grant the dedicated benchmark role only schema
   usage and table SELECT, INSERT and UPDATE as described in the SQL.
2. Configure `PROOFBENCH_BENCHMARK_DATABASE_URL` with that role's TLS connection
   URL and `PROOFBENCH_BENCHMARK_KEY` with a random secret of at least 32 bytes.
   Keep both in Render's secret environment settings.
3. Deploy the free service using `render.yaml`. Measure elapsed wall time from a
   client to `GET /health` after an idle period. Send authenticated POST requests
   to `/benchmark/run` and record the initial and secondary OCR times, peak RSS,
   and fingerprint. Only one benchmark runs at a time.
4. Restart the service, then POST to `/benchmark/reopen` with the same bearer
   key. Verify the fingerprint matches and both OCR runs complete. A 409 means
   the persisted evidence was missing or changed. A 503 means the run failed.
5. Record cold-start time, memory, OCR quality, restart persistence and failures
   before deciding whether to integrate the hosted service. Remove the benchmark
   data and revoke its dedicated role when the test is complete, with owner
   authorization. No paid upgrade is required or configured here.

The probe stores only the repository's built-in synthetic sample images. Its
database table is for the benchmark alone and is not the final evidence store.

The service also runs the probe automatically on startup. The first startup
persists the fixtures and logs `mode: initial`. A later restart reads the same
evidence and logs `mode: reopen`. Inspect Render's Logs for the results. The
bearer secret stays inside the service.

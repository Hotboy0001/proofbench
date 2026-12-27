# Proofbench

Proofbench is a local identity verification sandbox. A business creates a check and sends the applicant a one-time link. The applicant enters synthetic details, captures or selects a synthetic ID and selfie, and submits the evidence for secondary verification.

## Start the workspace

Requires Node.js 24 or later.

```sh
npm ci
npm start
```

1. Open [the verification workspace](http://127.0.0.1:4174/dashboard). Sign in with the Juniper Studio or Northstar Market operator key printed in the terminal.
2. Create a check using a fictional customer reference. Create its one-time link and open the applicant flow. Use the sample details and photos or provide your own **synthetic** images. Proofbench automatically looks for the card edges and reads the name and birth date. You can also add the back of the ID to scan a PDF417/AAMVA barcode when the browser provides `BarcodeDetector`; the reviewer sees the OCR value, browser-reported barcode value, and any disagreement for each field. Barcode values are not independently decoded by the server. If a field is unreadable, retake the photo or use **Crop and mark ID fields** for that field. Change the entered name to exercise an OCR mismatch.
3. Refresh the workspace. Open the saved evidence, run secondary OCR, optionally compare the faces from the stored images, and record a review decision.

The [camera demo](http://127.0.0.1:4174/) remains available for trying the browser OCR and face models without saving evidence. Camera access depends on browser permission and a secure context such as localhost.

## What is stored

The tenant-scoped case contains the submitted name and birth date, both processed JPEG captures, the extracted text, structured OCR fields, separately labeled browser-reported barcode fields, field comparisons from each OCR run, browser face-comparison reports, and the reviewer decision and note. The server decodes and re-encodes JPEGs before saving them, so the evidence contains the submitted image content without incidental image metadata. It does not save face embeddings. The images are only served through authenticated, tenant-scoped endpoints with caching disabled.

The applicant submits images and a browser face report. The server independently corrects a detected card crop, runs Tesseract.js, and compares the extracted fields with the entered values. Automatic extraction supports labeled fields and a targeted fallback for the supported Ohio-style portrait-left layout. It also emits structured candidates for state, country, address, postal code, document number, issue date, and expiration date, with confidence and source metadata. The browser back-image flow can report AAMVA/PDF417 values, and the front/back evidence is stored for tenant-scoped reviewer access. The reviewer sees OCR and reported barcode values side by side, with conflicts highlighted. Obvious low-resolution, extreme-lighting, and low-contrast captures are rejected before OCR. Any marked regions and the selected date order are saved with the submission and reused for secondary OCR. Incomplete or conflicting dates go to review. All submitted checks go to review. Face comparisons are browser-generated reports for the reviewer. The stored images can be compared again from the dashboard. Authenticity, liveness, and a server-side barcode decoder are planned for the hosted-provider phase.

Sandbox records persist in the embedded PostgreSQL database at `.proofbench/postgres`. They survive server restarts. Demo operator keys rotate at startup unless `PROOFBENCH_JUNIPER_KEY` and `PROOFBENCH_NORTHSTAR_KEY` are configured. The sandbox binds to loopback and stores synthetic records only. No live identity data or provider credentials belong here.

## API

Use the operator key as a Bearer token.

| Request | Purpose |
| --- | --- |
| POST /v1/checks | Create a check using a customer_reference JSON field and Idempotency-Key header. |
| GET /v1/checks/by-reference/{reference} | Get only the latest check ID and status for a reference in the authenticated tenant. References use letters, digits, hyphens, or underscores. |
| POST /v1/checks/{id}/invitation | Issue an expiring one-time link for an unopened check. |
| GET /v1/checks/{id} | Retrieve saved details, OCR runs, browser face reports, and the review outcome. |
| GET /v1/checks/{id}/photo/document | Retrieve the submitted ID image. |
| GET /v1/checks/{id}/photo/selfie | Retrieve the submitted selfie. |
| POST /v1/checks/{id}/rechecks | Rerun OCR on the stored ID and save a new result. |
| POST /v1/checks/{id}/face-rechecks | Save a reviewer’s browser face-comparison report. |
| POST /v1/checks/{id}/review | Record a review decision and note after secondary OCR. |

## Verification

```sh
npm run typecheck
npx playwright install chromium
npm test
\nnpm run test:unit
```

The browser suite uses an isolated in-memory database and synthetic evidence. See [the plan](PLAN.md) for the next milestones and [sample image sources](src/samples/SOURCES.md) for the synthetic portraits.

## Frontend follow-up

The frontend improvement pass still needs checked JavaScript types, axe accessibility scans, and incremental state consolidation. Face inference in a worker, Blob-based preview encoding, and model-worker caching need browser compatibility validation before release. Dashboard filtering and a fast mocked test split remain planned. The region picker already supports touch dragging with `touch-action: none`; its canvas now references the marked-area status text. A framework or bundler migration can be considered in a later pass.

# Proofbench product and engineering plan

## What we can build

Build a standalone identity verification product that a business can integrate through an API. The business creates a check and sends its applicant a link. The applicant enters their name and date of birth, photographs an ID, and captures a selfie. Proofbench compares the entered details with the document, checks the evidence, and returns a result the business can act on.

The first sellable version should support one business use case, one launch jurisdiction, one family of photo IDs, and one pilot customer. Confirm those choices with a design partner before committing to document coverage or live data collection. Start with pay-per-completed-check economics and measure the cost of retries and manual review before quoting a price.

## Starting point

The [current demo](README.md) already has camera and file input, English OCR with Tesseract.js, name and date comparison, and a one-to-one face comparison using Human. The prior browser run passed four tests covering synthetic matches, differences, unreadable images, and simulated camera capture. The demo's similarity threshold is experimental. It remains a synthetic environment.

Build Proofbench’s workflow, API, applicant experience, review policy, and customer dashboard in-house. Use a hosted verification provider for the first live pilot to handle sensitive image capture, document authenticity, face comparison, and liveness. Keep our own OCR and face experiments in the synthetic environment until we have data rights, representative evaluation, and a specific reason to bring a check in-house. A text match, document authenticity, face match, and liveness are distinct checks. [NIST SP 800-63A-4](https://pages.nist.gov/800-63-4/sp800-63a.html) · [Persona hosted flow documentation](https://docs.withpersona.com/hosted-flow)

## The first product experience

1. **Create a check.** A business issues a one-time link from its dashboard or API, with an opaque customer reference and an expiry.
2. **Enter details.** The applicant sees what will be collected, who processes it, and how to get help before enabling the camera. Collect the minimum fields needed for the agreed use case.
3. **Capture the ID.** Show the accepted document type and required sides. Guide applicants on lighting, glare, focus, framing, and retakes. Preserve progress through a permission error or interrupted upload.
4. **Capture the selfie.** Offer clear framing instructions and accessible prompts. Provide a staffed alternative when the applicant cannot complete camera or liveness steps.
5. **Return an outcome.** Show the applicant one next action. Give the business a status, a coarse reason code, and timestamps via API and signed webhook. The dashboard shows pending checks, cases that need action, and delivery history.

Keep checkout or onboarding decisions with the business. An inconclusive check sends the applicant to retry, review, or assisted verification. Staff resolve discrepancies and record a reason. A reviewer cannot waive missing authenticity or liveness evidence when the active policy requires it.

## Architecture for the first release

Use a single TypeScript web application, PostgreSQL, and one background worker from the same codebase. Keep the current browser demo available as a fixture and reuse its capture UX and field-comparison logic where applicable. Run synthetic and live environments with separate deployments, credentials, databases, and provider configurations. Serve live traffic only after the pilot gates are met.

| Component | First implementation |
| --- | --- |
| Applicant flow | Exchange an expiring one-time token for a scoped HTTPS session cookie. Hash invitation tokens at rest, consume them atomically, and remove them from browser history after exchange. Keep business credentials out of the browser. |
| Business dashboard and API | Tenant-scoped business users and API keys. Scope server queries and write commands to the authenticated tenant. Use MFA for administrators and reviewers. |
| Verification service | Store check state, policy version, attempt number, and outcomes. Start with a deterministic synthetic adapter. Add one hosted provider through the same adapter contract. |
| Worker | Process inbound events, reconcile stalled checks with the provider, and deliver customer webhooks. Record status updates and outbound event intent in one database transaction. |
| Evidence | Keep raw IDs and selfies with the hosted provider during the pilot. Retain only approved operational fields and opaque evidence references in Proofbench. Keep raw biometric templates out of the application database. |
| Operations | Measure completion, retries, fallbacks, queue lag, and vendor errors. Use internal IDs in logs and traces. Exclude images, raw OCR, personal details, secrets, and session links from telemetry. |

Start with records for tenants, memberships, API keys, checks, attempts, check results, provider events, review actions, and outbound events. Require tenant scope on tenant-owned records and pin the policy version at check creation. Use unique constraints for provider event IDs and tenant-scoped idempotency keys. Persist a result version so stale events and repeated reviewer submissions cannot overwrite a newer decision.

### API and state

| Contract | Behavior |
| --- | --- |
| POST /v1/checks | Accept a customer reference and an idempotency key. Return the check ID and status. A repeated key with the same request resolves to the same check. A repeated key with a different request returns a conflict. |
| POST /v1/checks/{id}/invitation | Issue an expiring link for an eligible check and return its secret once. A replacement revokes any previous unused link in the same transaction. Once redeemed, the applicant session follows its own expiry and recovery rules. |
| GET /v1/checks/{id} | Return status, coarse check results, and timestamps. Authenticate tenant ownership before reading. |
| Provider callback | Verify the signature over the original payload, validate the provider environment and check mapping, deduplicate the event, and reconcile disagreements against authoritative provider state. Treat the browser return URL as a navigation step. |
| Customer webhook | Deliver an event with an ID, signature, timestamp, check ID, and result version to a registered HTTPS endpoint. Enforce network egress rules for delivery. Retry with backoff, expose delivery status, and let customers reconcile through GET. |

Normal progression is **created → in progress → processing**. Processing can move to **verified**, **retry required**, **needs review**, or **unable to verify**. A retry opens a new attempt under the same check. Review resolves a case or requests another attempt. Pending checks can expire on a policy-defined schedule. Persist transitions on the server and use terminal states to protect closed checks from late callbacks. A provider timeout remains a processing or recovery condition until policy directs its resolution.

An individual check result can be **pass**, **fail**, or **inconclusive**. Store results for capture quality, name, date of birth, document authenticity, face similarity, and liveness independently. The server applies the workflow policy. A verified check requires every mandatory check to pass or a documented, expressly permitted resolution of a discrepancy.

## Work in this order

### Phase 1 — Multi-tenant sandbox

- Add a TypeScript application shell, database migrations, automated database setup, and synthetic tenants with operator accounts.
- Build the check creation endpoint, expiring applicant link, session exchange, status API, and dashboard list/detail.
- Connect the existing applicant screens to a synthetic adapter with deterministic results for pass, unreadable, mismatch, review, timeout, and expiry. Add signed outbound events and delivery history.
- **Done when** a business can create a check, an applicant can complete it using fixtures, and the business sees the same result in the dashboard, API, and webhook. Independently test cross-tenant access, expired and consumed links, and repeat submissions.

### Phase 2 — Capture and model quality

- Improve capture guidance for blur, glare, crop, and orientation. Add retry states and test with physical iOS and Android devices as well as desktop browsers.
- Improve parsing for the selected document family. Use labeled fields and locale-aware dates. Exercise hyphens, apostrophes, diacritics, and different name orders. Route ambiguous dates, low-confidence OCR, and substantive name differences to correction or review.
- Build a versioned synthetic fixture set with exact expected extraction and policy results. Track exact field accuracy, retry rate, no-face and multi-face behavior, and comparison latency.
- **Done when** the fixed fixture suite reproduces every outcome, device testing covers camera denial and return after interruption, and uncertain evidence consistently follows the retry or review path.

### Phase 3 — Hosted provider and operational readiness

- Compare candidate providers on exact document and country coverage, accessibility and fallback, identity evidence checks, liveness evaluation, supported callbacks, retention and deletion controls, uptime, and all-in pilot cost. Pick one with the design partner and test the integration with synthetic data.
- Verify every provider status mapping, duplicate and out-of-order callbacks, transient outages, reconciliation, and credential rotation. Provide an operator control to pause new checks.
- Define who can access evidence and for how long, including at the provider, and record how deletion is verified. Get jurisdiction- and use-case-specific privacy and legal review of biometric processing, applicant notices, alternative routes, vendor terms, and retention before enabling real collection.
- Build the review queue, staff access controls, audit trail, support workflow, and incident runbook. Practice handling inaccessible capture, vendor outage, and a deletion request.
- **Done when** the hosted sandbox, data lifecycle, failure recovery, access tests, and support procedures pass, and the approved pilot scope is recorded.

### Phase 4 — Limited live pilot

- Start with a single customer and a capped cohort. Give a named reviewer responsibility for inconclusive and adverse outcomes and provide an assisted path for applicants.
- Measure completion rate, first-attempt success, retry and review rate, time to decision, support contacts, and total cost per completed check. Spell out each denominator, including how expired or abandoned checks are reported.
- Review early cases with the design partner and reconcile outcomes with provider records. Set go/no-go thresholds with that customer before the first applicant starts. Pause enrolment on an unresolved access or data-handling incident, missing required evidence, or an unstaffed review queue.
- **Done when** the agreed targets are met, open incidents are resolved, deletion has been demonstrated, and the partner confirms the integration is ready for wider use.

## How to evaluate an in-house model later

Build separate, versioned evaluation sets for OCR, document authenticity, and one-to-one face comparison. Use synthetic data for engineering tests and an authorized representative dataset for accuracy claims. Keep people and document examples used for tuning out of the held-out test set. Measure field-level extraction error, false matches, false non-matches, and inconclusive rates. Check results across the devices and populations relevant to the pilot, report sample counts and uncertainty, and assess liveness separately. Select operating thresholds against the business impact of errors. Use a review band, test proposed models in shadow mode with authorized data, and require a rollback path before switching. [NIST proofing requirements and biometric performance criteria](https://pages.nist.gov/800-63-4/sp800-63a/ial-general/)

## Privacy and security checks to demonstrate

- A tenant cannot read or change another tenant's checks, files, review actions, or delivery logs. An applicant session is valid only for its check and rejects stale submissions after expiry.
- Webhook duplicates, replayed events, stale results, and retries after partial failure cannot accidentally finalize twice or reverse a newer decision.
- Camera denial, low-confidence OCR, vendor downtime, and missing required evidence lead to recovery or review. Capture and results remain usable with keyboard and screen-reader navigation.
- Live evidence can be deleted on the agreed schedule, including at the provider. Access and deletion are auditable. Backup expiration and restored-data deletion are tested.
- If server-side uploads are introduced, constrain them to authenticated, check-scoped uploads. Validate decoded file type, size, and dimensions, and use private storage and isolated image processing. [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)

## First pull request

Implement one synthetic vertical slice. Scaffold the TypeScript app and PostgreSQL migrations, create two seed tenants, implement check creation and retrieval, issue and exchange a one-time applicant link for a scoped session, and connect the existing sample flow to server-generated fixture outcomes. CI should prove that a check can reach a final status and tenant B cannot access tenant A's check. That gives the next pull request a working foundation for the dashboard, review queue, and signed webhooks.

## Implementation checkpoint

The synthetic workflow now retains entered details, the submitted photo pair, server OCR comparisons, browser face-comparison reports, and reviewer decisions. An authorized operator can re-read the stored ID and rerun face comparison without asking the applicant to resubmit. The initial evidence and subsequent checks remain available as separate records. For a live pilot, retention and reviewer access must follow the approved policy across Proofbench and the hosted provider.

The next Phase 1 assignment is signed outbound events and delivery history. See the [workspace run instructions](README.md) for the current build.

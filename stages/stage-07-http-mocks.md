# Stage 07 — Third-party API mocks (WireMock + Prism), record → replay

**Goal:** replace shared sandboxes. Record a real API once online, replay it offline forever, and debug mismatches quickly.
**Depends on:** 06. **Read first:** specs/05 (Stage 07 table), specs/02 (Mocks), specs/03 §1 and §6, specs/04 (`mounts[]`), specs/06 §6, ADR-003.

## Deliverables
1. `http-mock` asset (WireMock 3.x, pinned):
   - mounts `mappings/` and `__files/` read-only, creating them if missing;
   - params `globalResponseTemplating`, `latency`, `strict`, `recordTarget`;
   - outputs `baseUrl` and `adminUrl`;
   - env default `<INSTANCE>_BASE_URL` (e.g. `PAYMENTS_API_BASE_URL`), plus a Spring form `lam.mocks.<instance>.base-url`, documented as something the user maps in their own config.
2. A WireMock admin client in core (typed, small), behind an `HttpMockAdmin` interface for testing.
3. `lamctl mock record <inst> [--target]`:
   - starts WireMock recording (`/__admin/recordings/start`) against the target with `persist: false`, no `extractBodyCriteria`, and `captureHeaders` set to `Authorization`, `X-Api-Key` and `mockRecord.captureHeaders` (WireMock records no request headers otherwise). Verify inline bodies and nonpersistent stubs against the pinned image using the [WireMock recording reference](https://wiremock.org/docs/record-playback/).
   - prints the base URL to point the app at, and that recording is active;
   - `mocks.<inst>.mode = record` in state.
4. `lamctl mock replay <inst>`:
   - stops recording, sanitizes the returned mappings in memory, writes only the sanitized files (large bodies may go to `__files/`), then resets WireMock's mappings so it drops the raw stubs and loads the files. On failure, clear transient stubs, proxy and request journal and retain the last good fixtures.
   - pretty-prints the JSON, sorts it deterministically, and names files by `method-path-hash.json`;
   - strips volatile headers (Date, Set-Cookie, request ids; the configurable list `mockRecord.stripHeaders`);
   - redacts values matching `mockRecord.redact` patterns (Authorization, api keys) by the replay-safe rules of specs/06 §6;
   - switches mode to replay.
5. `lamctl mock requests <inst> [--unmatched] [--since]`: reads the request journal and the near-misses API. Shows the closest stub and a field-by-field diff for unmatched requests.
6. `openapi-mock` asset (Prism): `spec` path (or URL → downloaded at install into `.lam/cache`, recorded in the lock for offline use), `dynamic`, `validateRequests`.
7. Docs: a "Mocking third-party APIs" guide (record once, commit mappings, review for secrets).

## Additional deliverables

Use spec 04 read-only mounts and the isolation and redaction requirements of spec 06.
Gate recording before enabling an upstream proxy. Reconcile interrupted recordings to
local-only replay. Cache URL specs and all remote references by digest for stage 09.
Exercise full catalog conformance for both mock assets.

## Acceptance criteria
- **AC-07.1** `@docker`: an `http-mock` instance with a fixture mapping returns the stubbed response at `baseUrl`.
- **AC-07.2** `@docker`: record against a local fake "real API" (a tiny Node server started by the test, reachable from the container via `host.docker.internal`; on Linux add `extra_hosts: host-gateway`). Issue 3 requests, run `mock replay`, stop the fake API, and the same 3 requests return identical bodies.
- **AC-07.3** Recorded files contain no `Authorization` value and no `Date` header (assert on disk).
- **AC-07.4** Recorded file names and contents are deterministic: recording twice gives byte-identical output.
- **AC-07.5** `@docker`: `lamctl mock requests payments-api --unmatched --json` returns the unmatched request with a nearest-stub diff.
- **AC-07.6** `@docker`: `openapi-mock` with the petstore fixture returns a schema-valid example for `GET /pets`.
- **AC-07.7** `openapi-mock` with a URL spec works after install with `--offline` (the cached spec is used).
- **AC-07.8** `host.docker.internal` resolution works in rendered compose on all 3 OSes (snapshot shows `extra_hosts` on Linux only, via the platform-specific renderer branch).
- **AC-07.9** `@docker` Record, replay, down with volume removal, recreate using only committed fixtures and repeat disconnected. Assert matching bodies, strict unmatched behavior and no upstream fallback.
- **AC-07.10** Assert redaction across headers, query strings, JSON bodies, separate payload files, journal near-misses, diagnostics and custom patterns. Unsupported payloads exit 3 with `LAM_E_RECORDING_UNSAFE` and leave no raw data in the project.
- **AC-07.11** Interrupt recording and restart offline. No proxy resumes, temporary data is cleaned and replay fixtures remain valid. Offline record fails before changing any mode.
- **AC-07.12** `@docker` A URL OpenAPI fixture with a nested reference validates offline after the source disappears. Changed locked bytes require explicit update. Verify latency, dynamic responses, request validation and templating.
- **AC-07.13** `@docker` Both mocks pass applicable conformance steps including cleanup. Verify `--since` and `--unmatched` together.
- **AC-07.14** `@docker` Record a request with a secret in a header, the query string and the JSON body, then replay it offline. The same request matches, also with a different secret value. Missing sensitive fields, a missing captured header or changed non-secret predicates must not match. Cover a default header and one from `mockRecord.captureHeaders`. The response shows `__LAM_REDACTED__` unchanged with global templating on.
- **AC-07.15** `@docker` Record large text and binary responses with both project mounts read-only. Verify inline capture and no files written by WireMock. lamctl alone publishes sanitized fixtures. Unsupported content leaves the previous fixtures intact. After reset, no raw mapping or proxy is active.

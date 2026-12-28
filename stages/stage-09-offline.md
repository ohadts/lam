# Stage 09 — Offline mode

**Goal:** after one online preparation step, every local workflow works without external connectivity, and this is proven by tests.
**Depends on:** 08. **Read first:** specs/00 (goal 3), specs/02 (Offline), specs/03 §2 and §6, specs/01 §3 rules.

## Deliverables
1. Extend the existing network policy in core: every code path that may touch the network (resolver git/npm fetch, image pull, openapi spec download, record mode) goes through a `NetworkGate`. With `--offline` (or `settings.offline: true`, or `LAM_OFFLINE=1`) the gate throws `LAM_E_OFFLINE_REQUIRED` (exit 6) naming the missing thing.
2. Auto-offline: when an image or manifest is missing and the network is unreachable (a fast DNS/TCP probe, 1.5 s), fail with the same error and the hint `run lamctl pull while online`. Never hang on a pull.
3. `lamctl pull`: resolves all manifests and pulls every image (including helper images: snapshot helper, managed dependencies), showing progress. `--all-platforms` pulls amd64+arm64 for building bundles for teammates.
4. `lamctl cache save|load|ls|prune`:
   - image tarballs in `~/.lam/cache/images/<digest>.tar` plus original platform manifests and config identities per specs/03 §2;
   - `save` exports the images the current project needs; `load` imports them into Docker;
   - `prune` removes tarballs not referenced by any known project (those in `~/.lam/projects.json`, maintained since stage 03).
5. `lamctl bundle [-o file]` / `lamctl bundle load <file>`: one tar with locked asset files (including built-ins and generators), the lock, original platform manifests, image tarballs and cached OpenAPI specs. `load` verifies digests.
6. `lamctl doctor [--offline]`. Checks, each with a pass/warn/fail and a hint:
   - runtime installed and running, compose v2;
   - Docker memory vs. the sum of the assets' `resources.memory`;
   - disk space;
   - pinned ports free or held by the intended service;
   - Windows excluded port ranges;
   - all images present locally (offline);
   - lock consistent with lam.yaml;
   - EULAs accepted;
   - clock skew (affects Azure SAS).
   Exit 0 only when no blocking check fails. Do not contact an external clock when offline.
   Doctor changes nothing; each finding names the command that fixes it.

## Additional deliverables

Complete the stage 02 gate and specs/03 §6. Separate tests for zero attempted external
traffic from tests for successful disconnected operation. Exercise both automatic cached
operation and explicit offline mode. Run tests with explicit license acceptance. Doctor must
share the planner's port ownership and readiness preflight rules.

## Acceptance criteria
- **AC-09.1** Unit: every module that imports a network-capable client goes through `NetworkGate` (lint rule + test).
- **AC-09.2** `@docker` On an isolated Linux CI host or VM run `pull`, then block external egress for the CLI, daemon and managed networks while preserving loopback, Docker control and local service traffic. `up` for the full example succeeds with and without `--offline` from stopped containers. Instrument DNS and outbound attempts for each actor. Require zero external attempts from lamctl and Docker. Catalog containers must become healthy and serve real client operations while blocked. Report their attempts separately for README review, without failing on attempts alone. Attribute forwarded DNS to the initiating actor. Verify instrumentation with controls and record the isolation technique in an ADR.
- **AC-09.3** `--offline` with a missing image → exit 6 naming the image within 3 s.
- **AC-09.4** Unreachable network and no `--offline` flag, missing image → exits 6 within 5 s (no hang).
- **AC-09.5** `@docker`: On disposable classic and containerd stores, bundle, remove project images, load and run `lamctl up --offline`. Prove that each running image matches the lock even when registry digests are absent. Reuse AC-03.24 evidence for the fallback choice.
- **AC-09.6** `lamctl doctor --json` returns structured checks. A fake runtime with low memory produces a `warn` for Service Bus.
- **AC-09.7** A tampered bundle (one byte flipped in an image tar) fails `bundle load` with `LAM_E_DIGEST_MISMATCH`.
- **AC-09.8** `@docker` Load a bundle in a separate clean environment with matching checkout, empty LAM_HOME, no generated files, no Docker images or registry access and independent approvals. Run on both image stores. Start offline, verify real client connectivity and confirm that each running image has the verified platform config (specs/03 §2).
- **AC-09.9** `pull --all-platforms` and bundle round-trip both target inventories for supported images. Verify arch selection and explicit handling of unsupported platforms. Include helpers, generators, managed assets and nested OpenAPI inputs.
- **AC-09.10** Test cache save/load/ls/prune across two known projects, including restored manifest metadata. Preserve shared artifacts, reject corruption before import and skip unreachable external probes under every offline override.
- **AC-09.11** `doctor` reports stale process locks and missing generated files with the command that fixes each, and changes nothing itself. An owned port passes. A foreign pin, missing acceptance and stale lock fail.
- **AC-09.12** Run offline run/env, seed, reset, snapshot/restore, replay, status, logs and down using local services. Test recording and sync refusals with injected adapters until stage 10.
- **AC-09.13** Before importing any content reject mismatched locks, a historical built-in missing from the installed release index, mismatched platform manifests or configs, invalid inventories, corrupt sidecars, missing references, path escapes and tampered images.
- **AC-09.14** A bundle created by an older CLI loads with a newer CLI whose release index covers the locked definitions. Verify an offline cache hit for all restored generators. Changing release metadata inside the bundle cannot grant trust.

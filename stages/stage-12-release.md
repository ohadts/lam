# Stage 12 — Hardening and release v1.0.0

**Goal:** a v1.0.0 the team can install with `npm i -g`, with a repeatable release process.
**Depends on:** 11. **Read first:** ADR-006, ADR-010, specs/00 (product acceptance), specs/04 §5 (release index), specs/06 §2, §5–§6 and §8–§9.

## Deliverables
1. Hardening pass:
   - fuzz the interpolation parser and the lam.yaml loader (fast-check, ≥ 10k cases each, no crashes, only LamErrors);
   - review every `LAM_E_*` hint for accuracy;
   - remove dead code; dependency audit (`pnpm audit`, licence check: no GPL in runtime deps).
2. Packaging:
   - generate and ship the built-in release index per specs/04 §5. Bootstrap the first release with current entries and verify retention on every subsequent pack.
   - the published `lamctl` bundles core, runtime-docker and catalog (one install, no peer setup);
   - check install size (target < 15 MB unpacked) and cold start (`lamctl --version` < 300 ms).
3. Release automation: changesets, a `release.yml` workflow (tag → build → test → npm publish with provenance), and a GitHub release with notes.
4. Resolve ADR-010 (npm scope) and make it `accepted`.
5. `docs/release-checklist.md` + `SMOKE.md`: the manual/self-hosted smoke run on **macOS (Apple Silicon), Windows 11 (Docker Desktop, PowerShell and cmd) and Linux**. It covers install → init → install postgres redis azure-service-bus http-mock → up → run → snapshot/restore → offline up → uninstall. Results are recorded in `docs/smoke-results/<version>.md`.
6. `examples/` README: a 5-minute walkthrough.
7. Roadmap doc `docs/roadmap.md` with the post-v1 backlog from specs/05, the hosted registry (ADR-012), the containerised app (ADR-004), Podman, a standalone binary, and an update notifier.

## Additional deliverables

Before publishing, perform an explicit security, recovery and platform verification pass
against specs/06 §§5–9. Enforce coverage and release gates in CI. Ship versioned schemas
inside the CLI tarball. Re-run the stage 10 product flow from the packed CLI. Include
native cmd and PowerShell in required Windows evidence. Document matrix gaps without
counting a template, dry run or pending human check as a release pass.

## Acceptance criteria
- **AC-12.1** Fuzz suites run in CI with zero crashes.
- **AC-12.2** `npm pack` of `lamctl` → `npm i -g ./lamctl-*.tgz` in a clean container → `lamctl --version` and fake-e2e pass.
- **AC-12.3** Unpacked size < 15 MB; `lamctl --version` cold start < 300 ms on the Linux runner (report both numbers).
- **AC-12.4** No runtime dependency with a GPL/AGPL licence (licence-checker test).
- **AC-12.5** The release workflow passes `actionlint` and dry-runs successfully (`npm publish --dry-run`).
- **AC-12.6** `docs/smoke-results/1.0.0.md` template exists with all three OS sections. Record Linux only after a real pass and mark outstanding macOS/Windows runs **"pending human run"**. Keep this criterion pending until actual required runs are recorded. Publication must remain blocked. When this is the only open criterion, close the stage as `done (human-pending)`.
- **AC-12.7** All earlier `docker-pending` and `jdk-pending` items, including Maven prerequisites, have verified passing results.
- **AC-12.8** CI enforces at least 90% core and 75% CLI line coverage, unique AC mappings and no unresolved Docker-pending or JDK-pending results.
- **AC-12.9** Inspect the installed tarball for both editor schemas, catalog definitions, generators and sidecars. Verify scaffolded URLs map to distributed files without separate core publication.
- **AC-12.10** `@docker` `@jdk` `@maven` Repeat stage 10's full product acceptance flow with the globally installed tarball. First healthy startup under 5 minutes excluding image downloads. Record wall time, excluded pulls and clone-to-green duration. Preserve disconnected test evidence.
- **AC-12.11** Negative fixtures verify path containment, links, archive extraction, mount and hook boundaries, generator approvals and secret handling across logs, errors, plans, generated files and recorded fixtures.
- **AC-12.12** `@docker` Repeat interrupted install, up, reset and restore with persisted state and a restarted Docker engine. Verify data recovery, no duplicate hooks or seeds and no leaked locks or temporary credentials.
- **AC-12.13** Publish the support matrix per spec 06 §9. Exercise spaces, Unicode, drive letters, CRLF, command shims and Ctrl-C. Separate simulated from real passes and record limitations for each runtime.
- **AC-12.14** Prove release automation refuses missing real smoke evidence, pending AC-12.6, missing product tests or unresolved Docker, JDK or Maven checks. It requires verified Linux, Apple Silicon and Windows 11 PowerShell and cmd runs before publication. Test the gate with fixtures; it does not need the real runs to pass.
- **AC-12.15** Inspect the packed CLI's built-in release index. Compare with a previous release fixture, reject changed or lost entries and run a project locked to the previous release with a fresh home and verified bundle. No generator prompt or silent upgrade.

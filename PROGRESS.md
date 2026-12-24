# PROGRESS

The agent keeps this file current. Status values: `todo` · `in-progress` · `done` · `done (docker-pending)` · `done (jdk-pending)` · `done (human-pending)` · `blocked (see ADR-x)`.

## Session start checklist (agent)
- [ ] Read CLAUDE.md, this file, DECISIONS.md
- [ ] `docker info` → record available yes/no in the session log below
- [ ] If Docker is available: run every `docker-pending` suite first

## Stage status

| # | Stage | Status | Closing commit | Notes |
|---|---|---|---|---|
| 00 | Bootstrap | done | e7604c8 | All ACs pass; `@docker` test passed on 2026-12-24 |
| 01 | Schemas & model | done | 7e10938 | All ACs pass; none needs Docker |
| 02 | CLI shell & install | in-progress | | |
| 03 | Runtime engine | todo | | |
| 04 | Connections & env | todo | | |
| 05 | Core catalog | todo | | |
| 06 | Data lifecycle | todo | | |
| 07 | HTTP mocks | todo | | |
| 08 | Azure assets | todo | | |
| 09 | Offline mode | todo | | |
| 10 | Custom assets & registries | todo | | |
| 11 | DX polish | todo | | |
| 12 | Release v1.0.0 | todo | | |

## Docker-pending items
<!-- e.g. AC-03.4, AC-03.5 — written but not yet run against real Docker -->
- None. The stage 00 `@docker` test passed on 2026-12-24 (Docker 28.4.0, compose 2.39.2).

## Human-required items
- AC-12.6: macOS + Windows smoke runs (docs/smoke-results/1.0.0.md)
- npm publish credentials / scope ownership (ADR-010)

---

## Stage 00 — Bootstrap
**Plan:**
- [x] Workspace, root scripts, TypeScript/ESLint/Prettier/vitest config
- [x] Packages `core`, `runtime-docker`, `catalog`, `cli`, `testkit`, plus `e2e`
- [x] `describeDocker()` and the integration project
- [x] CI workflow, licence, contributing guide, docs placeholder

**Acceptance criteria:**
- [x] AC-00.1 — `pnpm install && pnpm verify` exits 0 on a clean clone. Checked on Windows with Node 22; Linux, macOS and Node 20 run in CI, which has not run yet
- [x] AC-00.2 — `e2e/src/cli.test.ts`
- [x] AC-00.3 — `tests/repo/lint-rules.test.ts`
- [x] AC-00.4 — `tests/repo/lint-rules.test.ts`
- [x] AC-00.5 — `tests/repo/scripts.test.ts`
- [x] AC-00.6 — `tests/repo/ci-workflow.test.ts` (schema validation; actionlint was not installed locally and runs in CI)

**Notes for next stage:**
- Workspace packages resolve to source through the `lam-source` export condition; only `test:e2e` needs a build.
- `core` tests cannot import `@lam/testkit` (cycle, ADR-102). Keep core's test helpers inside core.
- Shared dependency versions go in the `catalog:` block of `pnpm-workspace.yaml`. Check that they support Node 20.
- Docker tests: `*.integration.test.ts` + `describeDocker()`. `LAM_TEST_DOCKER=off|required` overrides detection.
- Usage errors in `lam` still exit 1 (commander's default). Stage 02 owns the exit-code mapping.
- Check the first CI run after pushing: Linux, macOS, Node 20 and actionlint are only covered there.

## Stage 01 — Schemas, model and interpolation
**Plan:**
- [x] Contract pass; valid and invalid fixtures in `packages/core/fixtures`
- [x] Schemas for all seven file formats, JSON Schema generation, migration stub
- [x] Error catalogue, `LamError`, generated `docs/errors.md`
- [x] Asset references, interpolation, parameter validation
- [x] Loading with located issues, semantic checks for projects and manifests
- [x] `editProjectFile`
- [x] `docs/files.md`, ADR-111 to ADR-114

**Acceptance criteria** (tests in `packages/core/src`):
- [x] AC-01.1 — `fixtures.test.ts`
- [x] AC-01.2 — `contracts.test.ts`
- [x] AC-01.3 — `project/edit.test.ts`
- [x] AC-01.4 — `refs/asset-ref.test.ts`
- [x] AC-01.5, AC-01.6 — `interpolation/interpolation.test.ts`
- [x] AC-01.7 — `params/parameters.test.ts`
- [x] AC-01.8, AC-01.9 — `contracts.test.ts`
- [x] AC-01.10 — `contracts.test.ts`, `fixtures.test.ts`
- [x] AC-01.11 — `fixtures.test.ts`, `params/parameters.test.ts` (port pins need the manifest)
- [x] AC-01.12, AC-01.13, AC-01.14 — `fixtures.test.ts`, `contracts.test.ts`
- [x] AC-01.15 — `fixtures.test.ts`, `contracts.test.ts`. Run on Windows only so far; Linux and macOS run in CI

**Notes for next stage:**
- Invalid fixtures mark the expected errors in place: `# !! LAM_E_CODE`. Add cases there first.
- Run `pnpm generate` after changing a schema or error code.
- `parseProjectFile` checks the file alone. Call `checkProjectAssets` once manifests are resolved, after turning `postgres@16` into a value for `versionParam`.
- `checkManifest` renders no Handlebars. Stage 02 adds that check with the template renderer (AC-02.20).
- `evaluate` and `evaluateOutputs` return `{ value, secret }`. Keep the flag when building plans.
- `editProjectFile` does not validate its result. After removing an instance, `env.vars` may still refer to it, so parse again before writing.
- `@lam/cli` does not ship `packages/core/schema` yet; the release stage needs it (specs/06 §6).

## Stage 02 — CLI shell, resolver, planner, install
**Plan:**
- [ ] Hashing, atomic writes, NetworkGate, settings precedence
- [ ] State store, project lock, project identity
- [ ] Resolver (built-in, file, registry interface), release index, manifest cache, lockfile
- [ ] Template renderer; default render in manifest validation
- [ ] Selection, port allocation, planner, env collisions, plan hash, resource diff, redaction
- [ ] Placeholder catalog: postgres, redis
- [ ] CLI: reporter, error handling, discovery; init, install, uninstall, list, info, search, version, plan
- [ ] Output schemas in testkit, fake e2e, docs, ADRs

<!-- Copy this block for each stage as you start it -->

## Session log
| Date | Docker | Stages touched | Summary |
|---|---|---|---|
| 2026-12-21 | no (daemon not running) | 00 | Bootstrapped the monorepo; `pnpm verify` green from a clean clone |
| 2026-12-24 | no (daemon not running) | 01 | Schemas, validation, interpolation and lam.yaml editing in core; all `pnpm verify` steps and e2e green |
| 2026-12-24 | yes (28.4.0) | 00 | Ran the pending `@docker` test; `pnpm verify` green with `LAM_TEST_DOCKER=required` |

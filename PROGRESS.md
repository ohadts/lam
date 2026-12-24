# PROGRESS

The agent keeps this file current. Status values: `todo` · `in-progress` · `done` · `done (docker-pending)` · `done (jdk-pending)` · `done (human-pending)` · `blocked (see ADR-x)`.

## Session start checklist (agent)
- [ ] Read CLAUDE.md, this file, DECISIONS.md
- [ ] `docker info` → record available yes/no in the session log below
- [ ] If Docker is available: run every `docker-pending` suite first

## Stage status

| # | Stage | Status | Closing commit | Notes |
|---|---|---|---|---|
| 00 | Bootstrap | done (docker-pending) | e7604c8 | All ACs pass; one `@docker` test not yet run |
| 01 | Schemas & model | todo | | |
| 02 | CLI shell & install | todo | | |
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
- Stage 00: `packages/runtime-docker/src/docker.integration.test.ts` (compose v2 plugin present). No AC depends on it.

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

<!-- Copy this block for each stage as you start it -->

## Session log
| Date | Docker | Stages touched | Summary |
|---|---|---|---|
| 2026-12-21 | no (daemon not running) | 00 | Bootstrapped the monorepo; `pnpm verify` green from a clean clone |

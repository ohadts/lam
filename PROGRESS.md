# PROGRESS

The agent keeps this file current. Status values: `todo` · `in-progress` · `done` · `done (docker-pending)` · `blocked (see ADR-x)`.

## Session start checklist (agent)
- [ ] Read CLAUDE.md, this file, DECISIONS.md
- [ ] `docker info` → record available yes/no in the session log below
- [ ] If Docker is available: run every `docker-pending` suite first

## Stage status

| # | Stage | Status | Closing commit | Notes |
|---|---|---|---|---|
| 2026-11-24 | no | 00 | Bootstrap monorepo; verify green (integration skipped) |
| 00 | Bootstrap | done | (stage-00 commit) | actionlint runs in CI only |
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

## Human-required items
- AC-12.6: macOS + Windows smoke runs (docs/smoke-results/1.0.0.md)
- npm publish credentials / scope ownership (ADR-010)

---

## Stage 00 — Bootstrap
**Plan:**
- [x] pnpm workspace: core, runtime-docker, catalog, cli, testkit, e2e (+ trivial tests)
- [x] Root scripts build/lint/typecheck/test:*/verify/format
- [x] ESLint flat config: dependency direction + process-spawn ban; Prettier
- [x] cli → dist/cli.js with shebang; `--version`, `--help`
- [x] vitest projects (unit/integration/e2e/smoke/repo), `describeDocker()` + skip banner
- [x] `.github/workflows/ci.yml` (3 OS × Node 20/22, integration on ubuntu, actionlint job)
- [x] editorconfig, gitattributes, gitignore, LICENSE, CONTRIBUTING, docs/README
- AC-00.1 `pnpm verify` green · AC-00.2 e2e/cli.test.ts · AC-00.3/00.4 test/lint-rules.test.ts · AC-00.5 test/integration-skip.test.ts · AC-00.6 test/ci-workflow.test.ts (structural; actionlint not installed locally, runs in CI)

**Notes for next stage:**
- Packages are source-only; import `@lam/core` etc. directly, no build needed except cli (ADR-100).
- Lint rule `@typescript-eslint/no-restricted-imports` is generated per package in eslint.config.js; edit `allowedDeps` there, not by hand.
- catalog may only `import type` from core.
- Docker tests: `*.docker.test.ts` + `describeDocker()`.

<!-- Copy this block for each stage as you start it -->

## Session log
| Date | Docker | Stages touched | Summary |
|---|---|---|---|

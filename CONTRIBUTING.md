# Contributing to LAM

Requirements: Node >= 20, pnpm (see `packageManager` in package.json), Docker with compose v2 for integration tests.

```bash
pnpm install
pnpm verify        # lint + typecheck + unit + fake e2e + integration (skipped without Docker)
```

| Script | What |
|---|---|
| `pnpm build` | bundles `packages/cli/dist/cli.js` |
| `pnpm test:unit` | `packages/*/src/**/*.test.ts` + repo checks in `test/` |
| `pnpm test:e2e` | builds, then spawns the real `lam` binary (`e2e/`) |
| `pnpm test:integration` | `*.docker.test.ts` suites; prints `SKIPPED: Docker not available` without Docker |
| `pnpm test:smoke` | `*.smoke.test.ts`, real Docker on a dev machine before releases |

Rules (full list in `specs/06-conventions.md`):
- Docker-dependent suites use `describeDocker()` from `@lam/testkit` and live in `*.docker.test.ts`.
- Package dependency direction (specs/01 §1) and the process-spawning ban are enforced by ESLint.
- Every acceptance criterion `AC-NN.M` has a test whose name starts with that ID.

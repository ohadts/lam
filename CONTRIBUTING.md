# Contributing to lamctl

## Setup

You need Node 20.19 or newer and [pnpm](https://pnpm.io) 10. Docker is optional.

```bash
pnpm install
pnpm verify
```

Workspace packages are used from their TypeScript source during development, so you only need
`pnpm build` to run the CLI itself: `node packages/cli/dist/cli.js --help`.

## Scripts

| Script                  | What it does                                                                |
| ----------------------- | --------------------------------------------------------------------------- |
| `pnpm verify`           | Lint, typecheck, unit and integration tests. Must be green before a commit. |
| `pnpm build`            | Build every package                                                         |
| `pnpm format`           | Format with prettier                                                        |
| `pnpm test:unit`        | Unit tests, plus checks on the repository itself (`tests/repo`)             |
| `pnpm test:integration` | Tests that need Docker, skipped when it is not available                    |
| `pnpm test:e2e`         | Build, then test the `lamctl` binary without Docker                         |
| `pnpm test:smoke`       | Real-Docker tests to run on a developer machine before a release            |

Run `pnpm generate` after changing a schema or an error code. It rewrites `packages/core/schema` and
`docs/errors.md`, and a test fails when they are out of date.

## Tests that need Docker

Put them in a `*.integration.test.ts` file and declare the suite with `describeDocker()` from
`@lam/testkit`. It tags the suite `@docker` and skips it when `docker info` fails. The
`LAM_TEST_DOCKER` variable overrides this: `off` always skips, `required` fails instead of
skipping. Tests that measure time go into `*.timed.test.ts`: they run alone, after all others.

## Rules the linter enforces

- Packages may only depend on each other in the direction given in `specs/01-architecture.md` §1.
- Only `runtime-docker`, `packages/cli/src/run` and test code may spawn processes.

The rest of the conventions are in `specs/06-conventions.md`.

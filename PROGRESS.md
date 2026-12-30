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
| 02 | CLI shell & install | done | e251f2a | All ACs pass; none needs Docker. Image digests come from fixtures until stage 03 (ADR-121) |
| 03 | Runtime engine | done | 8effb72 | All ACs pass with Docker 28.4.0 on Windows and 28.5 on Linux; the Compose snapshot on macOS and Linux runs in CI |
| 04 | Connections & env | done | 7517a87 | All ACs pass with Docker 28.4.0 on Windows; macOS signals run in CI |
| 05 | Core catalog | done | a194e29 | All ACs pass with Docker 28.4.0 on Windows (amd64) |
| 06 | Data lifecycle | done | e5cd59e | All ACs pass with Docker 28.4.0 on Windows (amd64) |
| 07 | HTTP mocks | done | e38b6be | All ACs pass with Docker 28.4.0 on Windows (amd64); recording from `localhost` on Linux not run |
| 08 | Azure assets | done | 9f0515a | All ACs pass with Docker 28.4.0 on Windows (amd64), with the Microsoft emulators since 2026-12-26 |
| 09 | Offline mode | done | 2412ed3 | All ACs pass with Docker 28.4.0 on Windows; the isolated tests run in nested Linux machines with both image stores (amd64) |
| 10 | Custom assets & registries | done | b41fdd2 | All ACs pass with Docker 28.4.0; the message step since 2026-12-26 |
| 11 | DX polish | done | 9f456bb | All ACs pass with Docker 28.4.0; first `lam up` of the example with cached images: 18.0 s (limit 60 s), in a nested Linux machine on Windows, not yet on the CI runner |
| 12 | Release v1.0.0 | done | 342302b | All ACs pass; the four smoke runs were done on 2026-12-29. Published on npm on 2026-12-29 (tag `v1.0.0`, `b96deb5`) |

## Docker-pending items
<!-- e.g. AC-03.4, AC-03.5 — written but not yet run against real Docker -->
- None. All suites passed on 2026-12-26 (Docker 28.4.0).

## Human-required items
- npm: the package is called `lamctl` (ADR-184). 1.0.0 is published. Delete the token and the secret `NPM_TOKEN`; right before the next release set up the trusted publisher (ADR-194, `docs/release-checklist.md`)
- GitHub: push, watch the first CI run, set the variable `LAM_ACCEPT_EULA` after reading the licences, switch on Pages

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
- [x] Hashing, atomic writes, NetworkGate, settings precedence
- [x] State store, project lock, project identity
- [x] Resolver (built-in, file, registry interface), release index, manifest cache, lockfile
- [x] Template renderer; default render in manifest validation
- [x] Selection, port allocation, planner, env collisions, plan hash, resource diff, redaction
- [x] Placeholder catalog: postgres, redis
- [x] CLI: reporter, error handling, discovery; init, install, uninstall, list, info, search, version, plan
- [x] Output schemas in testkit, fake e2e, docs, ADRs

**Acceptance criteria** (tests in `packages/core/src` unless a package is named):
- [x] AC-02.1, AC-02.2, AC-02.3, AC-02.4 — `cli: main.test.ts`
- [x] AC-02.5 — `plan/planner.test.ts`, `cli: run/excluded-ports.test.ts`
- [x] AC-02.6, AC-02.7, AC-02.8 — `plan/planner.test.ts`. The hash is a fixed snapshot, checked on Windows; Linux and macOS run in CI
- [x] AC-02.9 — `cli: main.test.ts`, schemas in `testkit: cli-output.ts`
- [x] AC-02.10 — `cli: main.test.ts`, `state/state.test.ts`
- [x] AC-02.11 — `cli: main.test.ts`
- [x] AC-02.12 — `e2e/src/cli.test.ts`. Passed on Windows; Linux and macOS run in CI, which has not run yet
- [x] AC-02.13, AC-02.16 — `resolve/lock.test.ts`, `cli: main.test.ts`
- [x] AC-02.14, AC-02.15 — `resolve/lock.test.ts`
- [x] AC-02.17 — `config/settings.test.ts`, `cli: main.test.ts`
- [x] AC-02.18, AC-02.19 — `plan/planner.test.ts`, `cli: main.test.ts`, `template/render.test.ts`
- [x] AC-02.20 — `template/render.test.ts`, `plan/planner.test.ts`
- [x] AC-02.21, AC-02.22 — `state/state.test.ts`, `cli: main.test.ts`

**Notes for next stage:**
- Replace `imageSource` in `packages/cli/src/images.ts` with the Docker adapter (ADR-121). Until then `lam install` cannot pin new images outside tests. Remove the note in `docs/cli.md`.
- `createPlan` returns `statePatch.ports`; write it to the state when applying. `install` does not store ports. `serviceRecords(plan)` gives the state entries that `compareWithApplied` reads later.
- Plans hold real secrets as `{ value, secret }`. Print only `redact(plan)`.
- `uninstall` neither stops containers nor has `--purge` yet, and `list` shows only `stopped` or `disabled`.
- Env output must also include instances that are already running (specs/03 §5); the planner takes only the selection.
- On Windows a port can look free on 127.0.0.1 although another program listens on 0.0.0.0. Report Docker's own bind error as `LAM_E_PORT_IN_USE`.
- Try redis without a password against real clients: its URL is then `redis://:@…`.

## Stage 03 — Runtime engine
**Plan:**
- [x] Spike: image references on both Docker image stores (ADR-122)
- [x] Runtime interface, Docker Compose driver, `FakeRuntime` (ADR-123, ADR-125)
- [x] Engine: reconciliation, journal, readiness, hooks, recovery (ADR-126)
- [x] Project identity from Docker labels, `projects.json` with its own lock
- [x] Commands: up, down, restart, status, logs, exec, shell, open, diff, clean, export compose
- [x] Live install and uninstall, confirmations, Ctrl-C
- [x] Tests with `FakeRuntime` and real Docker, docs, ADRs

**Acceptance criteria** (tests in `packages/cli/src` unless a package is named):
- [x] AC-03.1, AC-03.2, AC-03.3 — `lifecycle.test.ts`. The snapshot is checked on Windows; Linux and macOS run in CI
- [x] AC-03.4, AC-03.6, AC-03.8, AC-03.9 — `lifecycle.integration.test.ts`
- [x] AC-03.5 — `lifecycle.integration.test.ts`. The 1 s limit is checked on Linux, in `stores.integration.test.ts`. On Windows the limit is 4 s
- [x] AC-03.7, AC-03.18 — `recovery.integration.test.ts`, `lifecycle.test.ts`
- [x] AC-03.10, AC-03.13, AC-03.14 — `projects.integration.test.ts`, `lifecycle.test.ts`, `lifecycle.integration.test.ts`
- [x] AC-03.11 — `runtime-docker: docker.test.ts`
- [x] AC-03.12, AC-03.21, AC-03.22 — `containers.integration.test.ts`; the terminal of `exec` in `stores.integration.test.ts`
- [x] AC-03.15, AC-03.16, AC-03.17, AC-03.19, AC-03.20, AC-03.23, AC-03.27, AC-03.28, AC-03.29 — `lifecycle.test.ts`
- [x] AC-03.24, AC-03.25 — `stores.integration.test.ts`, in Linux engines inside containers
- [x] AC-03.26 — `lifecycle.integration.test.ts`, `lifecycle.test.ts`

**Notes for next stage:**
- `prepareSession` (`cli: session.ts`) locks, plans and compares; `applySession` applies. Write env files at the end of `applyPlan`, before the journal is closed, and also on the no-op path when a file is missing.
- `diff` does not show changes of env files yet, because stage 04 creates them.
- A scoped `up` plans only the selection. Env files must also cover instances that are already running.
- `up --no-seed` is not an option yet; stage 06 adds it. Seeds belong after `postStart`.
- Bundles need the manifests in `cache/images/manifests` (ADR-122).
- Containers that ignore SIGTERM take 10 s to stop. Let test servers exit on it.

## Stage 04 — Connection outputs, env rendering, `lam run`
**Plan:**
- [x] Env renderers, shell detection, child environment and file comparison in core
- [x] Variables of running instances in scoped operations
- [x] Env files: ownership, Git, repair, `up`, `restart`, `install`, `uninstall`, `diff`
- [x] Commands `env`, `run` and `outputs`
- [x] Reduced example, tests with `FakeRuntime` and real Docker
- [x] Docs with a Spring Boot page, ADRs

**Acceptance criteria** (tests in `packages/cli/src` unless a package is named):
- [x] AC-04.1, AC-04.2 — `core: env/env.test.ts`; real shells in `run/child.test.ts`
- [x] AC-04.3 — `env.integration.test.ts`
- [x] AC-04.4, AC-04.6 — `env.test.ts`, and with the built binary in `e2e/src/cli.test.ts`
- [x] AC-04.5 — `run/child.test.ts`; the whole program on Linux, with and without a terminal, in `stores.integration.test.ts`. macOS runs in CI
- [x] AC-04.7, AC-04.8, AC-04.13, AC-04.14 — `env.test.ts`
- [x] AC-04.9, AC-04.12, AC-04.15 — `env.test.ts`, `env.integration.test.ts`
- [x] AC-04.10 — `env.test.ts`, `core: env/env.test.ts`
- [x] AC-04.11 — `env.test.ts`, `core: env/env.test.ts`

**Notes for next stage:**
- `readConnections` (`cli: connections.ts`) tells how to reach instances without starting anything. `instanceOutputs` and `applicationEnv` in core evaluate them.
- New catalog assets need `env.common`, and `spring` or `dotnet` blocks where those frameworks use other names. Without a block, `common` applies.
- `applyPlan` writes env files last (`writeOutputs`). Seeds of stage 06 belong before that.
- Assets with `requires` are still refused in the planner. When they come, `runningPeers` must add the providers of a profile (specs/03 §5).
- `examples/spring-minimal` is the reduced example; stage 08 exercises `examples/lam.yaml`.

## Stage 05 — Core catalog
**Plan:**
- [x] Requirements: named, shared and private providers; start, stop and replacement order
- [x] Generator runtime, approvals and `--allow-generators`
- [x] Conformance harness in testkit
- [x] The nine assets with README and conformance test
- [x] Release index, `pnpm catalog:check-images` and its CI step
- [x] All Docker suites green

**Acceptance criteria:**
- [x] AC-05.1, AC-05.2 — `packages/testkit/src/conformance.ts`, run by `packages/catalog/assets/*/test.spec.ts`
- [x] AC-05.3 — `packages/catalog/assets/kafka/test.spec.ts`
- [x] AC-05.4 — `packages/catalog/assets/rabbitmq/test.spec.ts`
- [x] AC-05.5, AC-05.11, AC-05.12 — `packages/cli/src/generators.test.ts`
- [x] AC-05.6 — `packages/core/src/resolve/generator.test.ts`
- [x] AC-05.7, AC-05.13, AC-05.16 — `packages/catalog/src/index.test.ts`
- [x] AC-05.8 — `packages/catalog/src/index.test.ts`, `tests/repo/ci-workflow.test.ts`; the script itself reported all 14 images as multi-arch on 2026-12-25
- [x] AC-05.9, AC-05.10, AC-05.14, AC-05.15 — `packages/cli/src/providers.test.ts` (with FakeRuntime)
- [x] AC-05.17 — `packages/cli/src/generators.test.ts`, `packages/catalog/src/index.test.ts`

**Notes for next stage:**
- The seed steps in the manifests are written but have never run. MongoDB accepts `js` and `json`: steps that use a source the project did not give must be skipped.
- Conformance steps 5 and 6 go into `describeRunning` in testkit. Only PostgreSQL has a logical snapshot; the others copy the volume.
- Docker tests cover the default versions. PostgreSQL 14, 15 and 17, Redis 8 and MongoDB 8.0 were only checked in the registry.
- Reaching healthy with outbound traffic blocked (specs/05) is not tested yet.
- After changing an asset, run `pnpm generate` and update its plan with `vitest run --project unit packages/catalog -u`.
- Docker Hub allows 100 anonymous manifest requests per hour. A full Docker run uses many of them; `docker login` raises the limit.

<!-- Copy this block for each stage as you start it -->

## Stage 06 — Data lifecycle
**Plan:**
- [x] Volume identity, seed tracking and seeding during `up`
- [x] Snapshot store, capture, staging and restore with a journal
- [x] `lam seed`, `reset`, `snapshot`, `restore`, `snapshots`, `up --no-seed`, `uninstall --purge` with snapshots
- [x] Conformance steps 5 and 6 for all nine assets
- [x] All suites green

**Acceptance criteria:**
- [x] AC-06.1, AC-06.2 — `packages/cli/src/data-postgres-seed.integration.test.ts`
- [x] AC-06.3 — `packages/cli/src/data-postgres-snapshot.integration.test.ts`, `data-volumes.integration.test.ts`
- [x] AC-06.4, AC-06.5, AC-06.6, AC-06.7, AC-06.8, AC-06.10, AC-06.11, AC-06.13, AC-06.15, AC-06.18 — `packages/cli/src/data.test.ts`
- [x] AC-06.9 — `packages/testkit/src/conformance.ts`, run by `packages/catalog/assets/*/test.spec.ts`
- [x] AC-06.12 — `packages/cli/src/data-busy.integration.test.ts` and `data.test.ts`
- [x] AC-06.16 — `packages/cli/src/data-volumes.integration.test.ts` and `data.test.ts`
- [x] AC-06.14 — `packages/cli/src/data-postgres-snapshot.integration.test.ts` and `data.test.ts`
- [x] AC-06.17 — `packages/cli/src/data-postgres-failure.integration.test.ts`, `data-postgres-seed.integration.test.ts`

**Notes for next stage:**
- Operations on data go through `packages/cli/src/commands/data.ts`: `stopInstances` with `continues`, then `prepareSession` and `applySession`. Pass `seeds: null` when data must not be touched.
- `state.json` has two journals per instance, `deleting` and `restoring`. `prepareSession` resolves them, so every command must start there.
- Stage 09: `lam pull` and bundles must include the image that copies volumes (`HELPER_IMAGE` in `packages/core/src/engine/data.ts`).
- An asset with `data.seed` or volumes must give `seed` and `data` in its conformance test, or say why it does not apply.
- Docker tests run in parallel files. `dockerProject()` gives each worker its own range for automatic ports; pinned ones must be unique (18301–18306 are taken).
- Only PostgreSQL has a dump that moves between versions; the other assets need `lam reset` for an engine upgrade.

## Stage 07 — HTTP mocks
**Plan:**
- [x] Manifest additions, API descriptions in the lock, `extra_hosts` on Linux
- [x] Redactor, recording sanitizer, fixture publisher, WireMock client
- [x] `http-mock` and `openapi-mock` with README and conformance test
- [x] `lam mock record|replay|requests`, `lam update` for API descriptions
- [x] Docs and ADRs

**Acceptance criteria:**
- [x] AC-07.1, AC-07.2, AC-07.5, AC-07.6, AC-07.9, AC-07.14, AC-07.15 — `packages/cli/src/mock.integration.test.ts`
- [x] AC-07.3 — `packages/core/src/mocks/recording.test.ts`; on disk in `mock.test.ts` and `mock.integration.test.ts`
- [x] AC-07.4 — `packages/core/src/mocks/recording.test.ts`, `packages/cli/src/mock.test.ts`
- [x] AC-07.7, AC-07.11 — `packages/cli/src/mock.test.ts`
- [x] AC-07.8 — `packages/cli/src/lifecycle.test.ts`
- [x] AC-07.10 — `packages/core/src/mocks/*.test.ts`, `packages/cli/src/mock.test.ts`
- [x] AC-07.12 — `mock.integration.test.ts`, `mock.test.ts`, `packages/catalog/assets/http-mock/test.spec.ts`
- [x] AC-07.13 — both `test.spec.ts` and `mock.integration.test.ts`

**Notes for next stage:**
- An asset with a required parameter gives it as `required` in its conformance test.
- Assets can mount an API description with `files[].openapi` and create folders in the project with `mounts[].create`.
- Stage 09: `lam pull` and bundles must include `.lam/cache/specs` (lock field `specs`) and the `HELPER_IMAGE`.
- Stage 10: `lam update` exists for API descriptions only (`packages/cli/src/commands/update.ts`).
- While an asset is new and unreleased, a changed manifest needs its entry removed from `release-index.json` before `pnpm generate`.
- `extra_hosts` and recording from `localhost` were not run on Linux; the test server listens on all addresses there.

## Stage 08 — Azure assets
**Plan:**
- [x] Licence and memory checks in core and CLI, `exports` for the certificate
- [x] `azurite`, `azure-service-bus`, `azure-event-hubs`, `azure-cosmos` with README and conformance test
- [x] Golden files for `Config.json` and the Spring properties
- [x] Example project and licensed Docker tests
- [x] "Azure locally" guide and ADRs

**Acceptance criteria** (the user accepted Microsoft's licences on 2026-12-26 for tests on their computer, ADR-157):
- [x] AC-08.1, AC-08.9 — `packages/cli/src/azure.test.ts`
- [x] AC-08.2, AC-08.12 — `packages/cli/src/licenses.test.ts`, `packages/core/src/preflight/preflight.test.ts`
- [x] AC-08.3 — `packages/catalog/assets/azure-service-bus/test.spec.ts`
- [x] AC-08.4 — `azure.integration.test.ts`, the plan in `azure.test.ts`
- [x] AC-08.5, AC-08.10 — `packages/catalog/assets/azure-event-hubs/test.spec.ts`, `azure.integration.test.ts`
- [x] AC-08.6 — `packages/catalog/assets/azurite/test.spec.ts`
- [x] AC-08.7 — `packages/catalog/assets/azure-cosmos/test.spec.ts`
- [x] AC-08.8 — `azure.integration.test.ts`, with all six instances
- [x] AC-08.11 — `azure.integration.test.ts`, with JDK 11
- [x] AC-08.13 — `azure.integration.test.ts`, and the conformance suites of all four assets
- [x] AC-08.14 — `packages/cli/src/generators.test.ts`

**Notes for next stage:**
- `requireLicenses` (`packages/cli/src/licenses.ts`) has to run in `lam pull` and bundle commands before any download.
- `lam doctor` can use `memoryShortages`, `describeShortage` and `missingLicenses` from core.
- None of the three Microsoft emulators has run with LAM: expect small fixes in readiness, the Cosmos creation script and the certificate host name when they first do.
- `release-index.json` can be rebuilt freely until the first release (ADR-152).

## Stage 09 — Offline mode
**Plan:**
- [x] `NetworkGate` for all requests, with a quick answer when there is no network, and lint rules
- [x] `lam pull`, `lam cache`, `lam bundle` with verified archives
- [x] `lam doctor`
- [x] Nested Docker machines for clean computers, both image stores and blocked traffic
- [x] Offline guide and ADRs

**Acceptance criteria:**
- [x] AC-09.1 — `tests/repo/lint-rules.test.ts`, `packages/core/src/net/gate.test.ts`
- [x] AC-09.2 — `packages/cli/src/traffic.integration.test.ts` (the example, with Service Bus when its licence is accepted)
- [x] AC-09.3, AC-09.7, AC-09.9, AC-09.10, AC-09.12, AC-09.13, AC-09.14 — `packages/cli/src/offline.test.ts`
- [x] AC-09.4 — `gate.test.ts`, `offline.test.ts`, `traffic.integration.test.ts`
- [x] AC-09.5, AC-09.8 — `packages/cli/src/stores.integration.test.ts`
- [x] AC-09.6, AC-09.11 — `packages/cli/src/doctor.test.ts`

**Notes for next stage:**
- Everything that downloads runs in `gate.request(what, run, target)`; a lint rule finds calls outside of it.
- `dind.test-support.ts` starts nested machines; `lam-test-mirror` caches Docker Hub for them, because of its limit of 100 downloads per hour.
- AC-10.11 has to extend `traffic` and `stores` by Git and npm assets.

## Stage 10 — Custom assets & registries
**Plan:**
- [x] Git and npm sources, registries, lock checks, bundles
- [x] `lam asset new|validate|test`, `lam registry`, `lam update` with a comparison, search over all sources
- [x] Registry template with workflow
- [x] Orders service and the product acceptance flow
- [x] Guide and ADRs

**Acceptance criteria:**
- [x] AC-10.1, AC-10.7, AC-10.12 — `packages/cli/src/asset.test.ts`, `asset.integration.test.ts`, `tests/repo/ci-workflow.test.ts` (actionlint 1.7.7 run by hand and in CI)
- [x] AC-10.2, AC-10.3, AC-10.5, AC-10.6, AC-10.9, AC-10.10 — `registries.test.ts`, `registry-changes.test.ts`, `npm-packages.test.ts`
- [x] AC-10.4, AC-10.15 — `npm-packages.test.ts` (real npm, packages from a local server)
- [x] AC-10.8 — `asset.integration.test.ts`
- [x] AC-10.11 — `remote.integration.test.ts`
- [x] AC-10.13, AC-10.14 — `acceptance.integration.test.ts`, with all six dependencies
- [x] AC-10.16 — `update.test.ts`

**Notes for next stage:**
- `FakeGit` and `FakeNpm` in `core/src/test-support.ts`; the CLI tests use the real programs with local repositories.
- Nested machines: `buildNestedDocker({ java: true })` for Java, `egress.test-support.ts` for blocked traffic.
- `lam update` prints with `reporter.nested()`; `lam asset test` runs the normal commands the same way.

## Stage 11 — Developer-experience polish
**Plan:**
- [x] `lam init --interactive` and `lam import compose`
- [x] `lam status --watch` with processor and memory use
- [x] Completion for four shells
- [x] Reasons for the 15 most common failures, suggestions as hints
- [x] Tests for profiles, output and network requests
- [x] Documentation site with generated references, guides and a workflow for GitHub Pages

**Acceptance criteria:**
- [x] AC-11.1, AC-11.2 — `packages/cli/src/import.test.ts`, `run/terminal.test.ts`
- [x] AC-11.3, AC-11.10 — `profiles.test.ts`
- [x] AC-11.4 — `completion.test.ts`; the scripts also tried by hand in fish, zsh (Alpine) and PowerShell 5.1
- [x] AC-11.5, AC-11.13 — `output.test.ts`, `main.test.ts`
- [x] AC-11.6, AC-11.11 — `requests.test.ts`
- [x] AC-11.7, AC-11.12 — `tests/repo/docs.test.ts`, `ci-workflow.test.ts`
- [x] AC-11.8 — `first-up.timed.test.ts`: 16.4 s with Service Bus (limit 60 s)
- [x] AC-11.9 — `watch.test.ts`, `containers.integration.test.ts`

**Notes for next stage:**
- `pnpm generate` also writes `docs/reference` and `docs/assets`; a test fails when they are old, or when a page names a command or flag that does not exist.
- npm's launcher for PowerShell loses `--` (ADR-172). The Windows smoke run has to use the installed package, not `node dist/cli.js`.
- `.github/workflows/docs.yml` needs GitHub Pages switched on in the repository settings. It has never run.
- Schemas have to be copied into the CLI package under `schema/`, where the first line of new manifests points.

## Stage 12 — Hardening and release v1.0.0
**Plan:**
- [x] Fuzzing, review of all hints, dependency audit and licences
- [x] Package with schemas, index and licence; install, size and start time in a clean container
- [x] Changesets, release workflow, gate with fixtures
- [x] Release checklist, smoke guide and results template, support matrix, roadmap, walkthrough of the example
- [x] Negative security tests, power cuts with a restarted engine, next release with an older lock
- [x] Tests of the Microsoft emulators
- [x] Smoke runs by a person; the name needs no npm scope (ADR-184)

**Acceptance criteria:**
- [x] AC-12.1 — `core/src/fuzz.test.ts`: 10,000 cases for each of 5 properties, with the unit tests
- [x] AC-12.2, AC-12.3, AC-12.9 — `e2e/src/package.integration.test.ts`, `start-time.timed.test.ts` in `node:20-slim`: 14.5 MB with dependencies (limit 15), `lam --version` 195 ms (limit 300) (Linux container on Windows, not yet the Linux runner)
- [x] AC-12.4, AC-12.8 — `tests/repo/release.test.ts`; coverage core 93.4 %, CLI 93.7 %
- [x] AC-12.5 — `release.test.ts`, `ci-workflow.test.ts`; actionlint and `npm publish --dry-run` also run by hand. The workflow itself has never run on GitHub
- [x] AC-12.6 — `docs/smoke-results/1.0.0.md`: Linux (in WSL 2), macOS, PowerShell and cmd passed on 2026-12-29, all with the same package
- [x] AC-12.7 — nothing waits for Docker, a JDK, Maven or a licence. The CI runner has to do the same once (`LAM_ACCEPT_EULA`)
- [x] AC-12.10 — `acceptance.integration.test.ts` with the package installed by npm: with Service Bus and next to seven other test files, 61 s to the first healthy start after 102 s of downloads (images from a local mirror), 181 s from `npm install` to green tests with Maven prepared
- [x] AC-12.11 — `security.test.ts`, `core/src/state/snapshots.test.ts`, and the older ones listed under stages 05, 07, 08 and 09
- [x] AC-12.12 — `power-loss.integration.test.ts`, `state.test.ts`
- [x] AC-12.13 — `docs/support-matrix.md`; `e2e/src/shells.integration.test.ts` in PowerShell 5.1 and cmd
- [x] AC-12.14 — `release.test.ts`
- [x] AC-12.15 — `release.integration.test.ts`, `release.test.ts`

**Found and fixed on the way:**
- An unpacked copy of a database stayed in `.lam` after a power cut during a restore (ADR-179).
- `tar` 7 had 22 known problems; LAM no longer uses it (ADR-175).
- Event Hubs sent Kafka clients to its AMQP port: new output `kafkaConnectionString` (ADR-180).
- `lam outputs <cosmos> cert` exported a certificate that the emulator does not serve (ADR-181).
- Unusual keys in `lam.yaml` made Node.js print a warning of its own.

**Notes for whoever releases:**
- Start with `docs/release-checklist.md`. The gate refuses 1.0.0 today, on purpose.
- The size is close to its limit of 15 MB; most of it is `zod` and `handlebars`.
- Only one run of the integration tests at a time: each builds the package in `packages/cli/dist`.

## Session log
| Date | Docker | Stages touched | Summary |
|---|---|---|---|
| 2026-12-21 | no (daemon not running) | 00 | Bootstrapped the monorepo; `pnpm verify` green from a clean clone |
| 2026-12-24 | no (daemon not running) | 01 | Schemas, validation, interpolation and lam.yaml editing in core; all `pnpm verify` steps and e2e green |
| 2026-12-24 | yes (28.4.0) | 00 | Ran the pending `@docker` test; `pnpm verify` green with `LAM_TEST_DOCKER=required` |
| 2026-12-24 | yes (28.4.0) | 02 | Resolver, lockfile, planner, state store and the first CLI commands; all `pnpm verify` steps and e2e green with `LAM_TEST_DOCKER=required` |
| 2026-12-24 | yes (28.4.0) | 03 | Docker driver, apply engine and lifecycle commands; fixed a race in the project lock; all `pnpm verify` steps and e2e green with `LAM_TEST_DOCKER=required` |
| 2026-12-25 | yes (28.4.0), shut down before the closing run | 04 | Env formats and files, `lam env`, `lam run`, `lam outputs`; lint, typecheck, unit, repo and e2e green, unit tests also in a Linux container; new Docker tests and the image store suite green; four older Docker suites pending |
| 2026-12-25 | yes (28.4.0) | 04 | Ran all Docker suites with `LAM_TEST_DOCKER=required`: 17 tests in 7 files passed |
| 2026-12-25 | yes (28.4.0) | 05 | Requirements, generators, conformance harness and nine core assets; all `pnpm verify` steps green with `LAM_TEST_DOCKER=required` (54 Docker tests in 16 files), e2e and `pnpm catalog:check-images` green |
| 2026-12-25 | yes (28.4.0) | 06 | Seeds, reset, snapshots and restore, conformance steps 5 and 6; `pnpm verify` green with `LAM_TEST_DOCKER=required` (81 Docker tests in 21 files), e2e green |
| 2026-12-25 | yes (28.4.0) | 07 | HTTP mocks with recording, API descriptions in the lock, `lam mock`; fixed a start-up race of the RabbitMQ asset; lint, types, unit, e2e and all 24 Docker suites (100 tests) green, RabbitMQ after its fix in a run of its own |
| 2026-12-26 | yes (28.4.0) | 08 | Licence and memory checks, four Azure assets, guide; Azurite and the example without Service Bus pass with Docker, tests of the Microsoft emulators skipped for lack of an accepted licence |
| 2026-12-26 | yes (28.4.0) | 09 | Pull, cache, bundles, doctor; nested Linux machines prove offline starts on both image stores and that nothing goes out; lint, types, unit, e2e and all Docker suites green (115 passed, 22 wait for Microsoft licences) |
| 2026-12-26 | yes (28.4.0) | 10 | Git and npm registries, asset authoring, update comparison, registry template, orders service with the acceptance flow in nested machines |
| 2026-12-26 | yes (28.4.0) | 11 | Interactive init, Compose import, live status, completion, reasons for failures, documentation site; fixed the lost `--` in PowerShell; all checks and all Docker suites green (120 passed, 22 wait for Microsoft licences) |
| 2026-12-26 | yes (28.4.0) | 12 | Package, release workflow and gate, fuzzing, security and power-cut tests, support matrix; all checks and all Docker suites green (132 passed, 22 wait for Microsoft licences) |
| 2026-12-26 | yes (28.4.0) | 08, 10, 12 | Licences accepted: Service Bus, Event Hubs and Cosmos DB ran for the first time; two defects fixed, tests that measure time run alone; all checks and all Docker suites green (156 passed, none skipped); first `lam up` of the example with Service Bus and cached images 16.4 s, `lam --version` 195 ms |
| 2026-12-26 | yes (28.4.0) | 00, 12 | CI failed on GitHub in a fresh checkout: the setup of the Docker tests needed a build, and two tests depended on symbols and colors of the terminal. Fixed; unit and e2e tests green in fresh checkouts on Windows and on Linux with Node 20 and 22. macOS and the whole Docker job still have to pass on GitHub |
| 2026-12-26 | yes (28.4.0) | 00, 09, 12 | More from CI: `lam cache` counted a project twice when it was reached through a link or a short Windows name (fixed, with a test); the program was unreadable in nested machines on Linux; slow disks of the Windows machines (ADR-183). Unit tests and the four affected Docker suites green here; the runs on GitHub still have to confirm it, and the macOS jobs have not run to the end yet |
| 2026-12-26 | yes (28.4.0) | all | Renamed the product, the package and the command to `lamctl` (ADR-184); files, variables and labels keep the prefix `lam`. Lint, types, unit, e2e and all Docker suites green (156 passed); CI green on Linux, macOS and Windows for c1bad71, except for limits of time in the Docker job |
| 2026-12-27 | – | 08, 12 | One Windows job on GitHub failed, most likely because a generator missed its 100 ms on a busy machine: it now gets three attempts (ADR-186). Release checklist: which npm token, and until when |
| 2026-12-27 | yes (28.4.0) | 03, 12 | Release run on GitHub: the Windows failure came back, so reads are repeated as well when Windows blocks a file (ADR-187, cause not proven); nested test machines say why they stop (ADR-188); more time for one test on slow Macs |
| 2026-12-27 | – | 01, 12 | CI green for 918e6c6 on all systems, Docker included. The release run then found a crash with its random tests: YAML values that contain themselves are now refused with a position (ADR-189); 1.25 million more random cases found nothing else |
| 2026-12-28 | – | 05, 12 | The occasional Windows failure on GitHub is explained and reproduced: a generator that never got its turn on a busy computer. The limit now goes by processor time (ADR-190) |
| 2026-12-29 | yes (28.4.0) | 02, 08, 12 | First smoke run on Apple silicon stopped at step 4: images that only exist for Intel were refused. They are emulated now (ADR-192) |
| 2026-12-29 | yes (28.4.0) | 12 | Second smoke run on Apple silicon: every output as expected (`docs/smoke-results/1.0.0-macos.txt`). The tester confirmed the steps it cannot show. Status `pass`; the digest now ignores the random order `pnpm pack` gives to dependencies (ADR-193) |
| 2026-12-29 | yes (28.4.0) | 11, 12 | Smoke run in PowerShell: steps 1 to 16 as expected. Tab offered files, because Windows (Controlled folder access) refused to save the profile; the script itself completes. Documentation extended. Completion and step 17 confirmed afterwards: `pass` |
| 2026-12-29 | yes (28.4.0) | 12 | Smoke run in cmd: every output as expected. The tester confirmed steps 12 and 14, which the output cannot show: `pass` |
| 2026-12-29 | – | 12 | Smoke run on Linux (WSL, own engine) stopped at step 4, because the buildx plugin was missing; the message said so. Documentation extended. After 1.0.0: `lamctl doctor` should check buildx, and the order of ports in `lamctl status` should be stable |
| 2026-12-29 | – | 12 | Linux smoke run passed after installing buildx: AC-12.6 and stage 12 closed. Left before publishing: the Maven wrapper on Windows with JDK 17, `NPM_TOKEN`, the tag |
| 2026-12-29 | yes (28.4.0) | 12 | Example on Windows with the package of the smoke runs: `lamctl run -- ./mvnw.cmd test` in PowerShell with Temurin 17.0.21.1, 8 tests passed, none skipped. Left before publishing: `NPM_TOKEN` and the tag |
| 2026-12-30 | yes (28.4.0) | 12 | Published version checked: content digest equals the package of the smoke runs, signatures and provenance verified, `install redis`, `up` and `down` work on Windows. npm also lists `0.0.0-stage`, its own placeholder for staged publishing. Next: trusted publishing in `release.yml`, then delete the token |
| 2026-12-30 | yes (28.4.0) | 12 | `release.yml` publishes with trusted publishing instead of a token (ADR-194). It cannot be tried before the next release |
| 2026-12-30 | yes (28.4.0) | 00, 11, 12 | Workflows: actions pinned to commits, Dependabot for them, one shared setup action (ADR-196). Lint, types, repository tests and actionlint green; every pin compared with its tag on GitHub. The shared action and Dependabot still have to run on GitHub |

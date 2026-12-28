# 06 — Engineering conventions

## 1. Language & tooling

- TypeScript `strict: true`, `noUncheckedIndexedAccess: true`, ESM only, target Node 20 LTS
  (CI also runs Node 22).
  > NOTE (ADR-100): CI runs Node 20 and 22, as §2 and stage 00 say.
- pnpm workspaces; `pnpm verify` = `lint && typecheck && test:unit && test:integration`
  (integration auto-skips without Docker, printing a loud banner).
- Formatting: prettier defaults, 100 cols. Lint: typescript-eslint recommended-type-checked
  + `eslint-plugin-n` + a rule forbidding `child_process` imports outside `runtime-docker`.
  > NOTE (ADR-101): `cli/src/run` and test-only code are also allowed to spawn processes.
- Build: tsup to ESM, one bundled `dist/cli.js` with a `#!/usr/bin/env node` banner.

## 2. Cross-platform: macOS, Windows, Linux from day one

This is a product requirement, not a nice-to-have. Native Windows means PowerShell / cmd
with Docker Desktop, **not only WSL2**.

Rules:
- **Paths:** never concatenate with `/`. Use `node:path` for host paths and `path.posix`
  for container paths. Keep two branded types: `HostPath` and `ContainerPath`.
  Converting a Windows host path for a bind mount: pass the absolute Windows path
  (`C:\Users\…`) straight through to compose (Docker Desktop accepts it); never hand-build
  `/c/Users/...`.
- **Line endings:** generated files are written with `\n`. Files copied into containers
  (seed scripts, shell scripts) are normalised from CRLF to LF before copying. Add
  `.gitattributes` in `lamctl init` recommending `lam/** text eol=lf`.
- **Shell:** never rely on `sh -c` on the **host**. Use execa with argument arrays.
  `lamctl run -- <cmd>` spawns via `execa(cmd, args, { shell: false })`, with a Windows fallback
  to `shell: true` only when the command is a `.cmd`/`.bat` shim (e.g. `mvnw.cmd`, `npm`).
  > NOTE (ADR-131): execa runs shims through `cmd.exe` itself and escapes the arguments, which
  > `shell: true` would not do. Ctrl-C in a terminal reaches the program without lamctl.
- **Signals:** on Windows, forward Ctrl-C to the child process as `SIGINT` where supported, and
  use `taskkill /T` as a fallback for process trees. Test explicitly.
- **Env var names** are case-insensitive on Windows: the env collision check must compare
  names case-insensitively on all platforms (so output is portable).
- **File locking / renames:** write files atomically (write tmp → rename) with a retry on
  `EPERM`/`EBUSY` (Windows antivirus).
- **Ports:** free-port detection binds `127.0.0.1` with `exclusive: true`; on Windows also
  check the excluded port ranges from Hyper-V (`netsh int ipv4 show excludedportrange`) and
  skip them during allocation. Cache the result per run.
- **Home dir:** `~/.lam` → `os.homedir()/.lam` everywhere; `LAM_HOME` overrides it.
- **Docker detection:** handle Docker Desktop (all OSes), Docker Engine (Linux), OrbStack and
  Colima (macOS), Rancher Desktop (all). Find the `docker` binary on PATH; on Windows also look in
  `%ProgramFiles%\Docker\Docker\resources\bin`. Require `docker compose` v2 (the plugin), not
  `docker-compose` v1.
- **Terminal:** colours and unicode symbols degrade cleanly on legacy Windows consoles
  (`is-unicode-supported` style check; fall back to ASCII `x`/`v`/`-`).

CI matrix (see stage 00): `ubuntu-latest`, `macos-latest`, `windows-latest` × Node 20/22.
> NOTE (ADR-191): macOS runs on a `self-hosted` runner instead of `macos-latest`.

Hosted macOS and Windows runners cannot run Linux containers reliably, so:
- **Linux:** full suite including `@docker`.
- **macOS + Windows:** unit tests, FakeRuntime e2e tests, and compose-render snapshot tests
  (so path and line-ending bugs are caught without Docker).
- **Real Docker on Windows/macOS:** the `@docker-smoke` suite is run by
  `pnpm test:smoke` on a developer machine before each release, and
  optionally on a self-hosted runner. The release checklist (stage 12) requires a recorded
  pass on all three OSes.

## 3. Errors

```ts
class LamError extends Error {
  code: `LAM_E_${string}`;   // stable, documented in docs/errors.md
  exitCode: number;          // per 02-cli-reference
  hint?: string;             // one actionable line
  details?: unknown;         // shown with --debug or --json
}
```

- Catalogue all codes in `packages/core/src/errors/codes.ts` and generate `docs/errors.md`
  from it (test that every code is documented).
- Validation errors aggregate: report *all* issues in lam.yaml at once, with file:line:col
  (the yaml Document API provides ranges).

## 4. Logging & output

- One `Reporter` abstraction in cli (human / json / quiet). Core emits typed events
  (`plan.created`, `service.healthy`, `hook.started`…); core never prints.
- `--debug` writes NDJSON logs to `.lam/logs/lam-<ts>.log`, keeps the last 10.
- Mask secrets as `••••` in human output by default and always in logs. Env files written to disk contain real values (that is their job)
  and are git-ignored by `init`.

## 5. Testing

| Layer | Tool | Docker | Where |
|---|---|---|---|
| Unit | vitest | no | `packages/*/src/**/*.test.ts` |
| Plan snapshots | vitest snapshots of Plan JSON + rendered compose.yaml | no | core, runtime-docker |
| Integration | vitest, tag `@docker` | yes | runtime-docker, catalog conformance |
| E2E (fake) | spawn built `lamctl` with `LAM_RUNTIME=fake` | no | `e2e/` |
| E2E (real) | spawn built `lamctl` against `examples/` | yes | `e2e/`, tag `@docker` |
| Offline | e2e with network blocked (see stage 09) | yes | `e2e/offline` |

- Integration tests use unique project names (`lam-test-<random>`) and always tear down in
  `afterAll`, even on failure; a global teardown removes anything labelled
  `dev.lam.test=true` that is older than 1 hour.
- Timeouts: unit 5 s, integration 180 s per test, image pulls excluded via a global
  `pnpm test:prepare` that pre-pulls the images.
  > NOTE (ADR-183): unit tests get 20 s in CI.
- Enforce line coverage in CI (core ≥ 90%, CLI ≥ 75%). Fail on regression below either floor.
- Every acceptance criterion `AC-NN.M` has a test whose name starts with that ID.

### Java and Maven prerequisites

For `@jdk` checks, probe the required JDK tools first. Checks also tagged `@maven` use
the committed Maven wrapper (`mvnw.cmd` on Windows). A system Maven installation is
optional. Prepare the pinned distribution, plugins and dependencies online before isolation.
If the toolchain or its distribution is unavailable on the runner, write the test, report
the missing prerequisite by AC ID and use the `done (jdk-pending)` deferral in CLAUDE.md §5
for either tag. Record missing Docker independently when both are unavailable. Rerun each
pending check as soon as prerequisites are present. A broken wrapper, compilation failure,
missing dependency after successful preparation or failed assertion is a failure. CI must
provision these tools and the release gate must reject unresolved deferrals.

## 6. Security

- Bind published ports to `127.0.0.1` only. `settings.bindAddress: 0.0.0.0` is allowed but
  prints a warning on every `up`.
- No telemetry in v1. (If it is ever added: opt-in, documented, ADR required.)
- Manifests from `git`/`npm` sources are verified against lock digests.
- Generators: see 04 §5. Inspect content before executing. Disable npm lifecycle scripts
  during artifact fetching. Use an injected registry adapter with argument arrays and
  NetworkGate. Keep process spawning out of core. Use a narrowly scoped adapter under
  `cli/src/run` per ADR-101 and test that only permitted operations use it.
- Never write outside the project dir, `.lam/`, `LAM_HOME`, or a path the user passed explicitly.
- EULA-gated images (Microsoft emulators) require explicit, recorded acceptance.

### Trust boundaries

- Treat manifests, bundles, archives and generated paths as untrusted data. Canonicalize
  against the permitted root, resolve existing ancestors and reject traversal, absolute
  archive entries, drive/UNC escapes, escaping links, devices and overlapping destinations.
  Validate before extraction or writes, including on Windows. Never permit arbitrary
  host mounts, Docker socket access, host execution, privileged containers or host networking
  through the asset schema. Limit HTTP hooks to declared local service endpoints.
  Show image, mount and hook permissions during review. Untrusted validation never runs code.
- Propagate sensitivity through interpolation, templates, filters, URLs and composed values.
  Redact before formatting human, JSON, NDJSON, plan, diff, journal, debug and error output.
  `--show-secrets` applies only to explicit supported displays, never to logs.
  Env output, child injection and runtime configuration intentionally use real credentials.
  Ignore generated files in Git. On Linux and macOS, make `.lam/` owner-only (0700) and env
  output files 0600. Files mounted into containers stay world-readable inside `.lam/`, because
  containers often run as another user. Bind only the required file or subdirectory
  read-only. Use 0644 for mounted config and 0755 for directories inside the mount.
  Keep the parent `.lam/` private and never mount it wholesale. Raw child output belongs to the child. Warn users that child processes may print credentials.
- Strip volatile headers and sanitize Authorization, cookies, API keys, tokens, query
  parameters and sensitive body fields, including separate `__files` payloads, before
  publishing recordings. Never persist raw captures in the committed folder. Fail closed
  on payloads that cannot be sanitized safely. Remove temporary captures on failure or
  interruption. Apply the same masking to request journals and mismatch diagnostics.
- Sanitized stubs must still replay. In request matchers, replace a redacted header, query
  parameter or body field with a "present, any value" match, and record URLs as path plus
  separate query parameters rather than one exact URL. In responses, use the plain marker
  `__LAM_REDACTED__`, which no template engine interprets, and keep the JSON type of
  non-string values. Remove secret literals from every overlapping matcher, including
  full-body equality comparisons. Require the sensitive field to exist and preserve
  all non-sensitive predicates. A missing field or changed public field must not match.
  For headers this covers only captured ones: `Authorization`, `X-Api-Key` and any named in
  `mockRecord.captureHeaders`. WireMock ignores other request headers when matching.
  Warn when redaction makes two stubs identical, naming both.
- The distributed CLI includes versioned JSON Schemas under `schema/`. Use its resolved
  npm scope in scaffolded URLs. Verify these files in the packed artifact, independent
  of publication of internal packages.

## 7. Docs

- `docs/` markdown: getting-started, concepts, lam-yaml reference (generated from schema),
  asset-manifest reference (generated), per-asset pages (from catalog READMEs), CLI reference
  (generated from commander definitions), errors (generated), offline guide, Spring Boot guide,
  Windows notes, writing custom assets.
- A test fails if a CLI command exists without docs or docs mention a non-existent command.

## 8. Product-readiness (team tool now, product later)

Keep these cheap now so a product is possible later:
- Licence: Apache-2.0 for code; each catalog README states the upstream licence. (ADR-011)
- No hard-coded org names; registries and the npm scope are configuration.
- Stable, versioned file formats (`lamVersion`, `lockVersion`, `apiVersion`), with
  migration code paths from day one (even if v1 → v1 is a no-op).
- Registry protocol abstracted behind `RegistrySource` so a future hosted registry is just
  another source type.

## 9. Support evidence

Maintain a release matrix by OS, CPU, shell and engine. Distinguish verified combinations
(with version, date and evidence), expected-compatible but unverified combinations,
known limitations and unsupported combinations. Include macOS Intel and Apple Silicon,
Linux, native Windows PowerShell and cmd, WSL2, Docker Engine, Docker Desktop, OrbStack,
Rancher Desktop and Colima where applicable. Record amd64 emulation separately. A simulated
test does not count as a real-engine pass. Publish pending results honestly and block
release until the mandatory smoke runs in stage 12 are recorded.

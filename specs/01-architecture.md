# 01 — Architecture

## 1. Monorepo layout

```
lam/
├─ packages/
│  ├─ core/        @lam/core     — model, schemas, resolver, planner, interpolation, runtime iface
│  ├─ runtime-docker/ @lam/runtime-docker — Runtime impl: docker compose v2 driver
│  ├─ catalog/     @lam/catalog  — built-in asset manifests (+ optional generator modules)
│  ├─ cli/         lamctl        — commander-based CLI, rendering, prompts; bin: `lamctl`
│  └─ testkit/     @lam/testkit  — FakeRuntime, fixture builders, temp-project helpers
├─ docs/           user documentation (markdown; site generator in stage 11)
├─ examples/       sample project used by e2e tests
├─ specs/ stages/  (this spec set)
└─ e2e/            black-box tests that spawn the built `lamctl` binary
```

Dependency direction (enforced by lint rule / dependency-cruiser):
`cli → core, runtime-docker, catalog` · `runtime-docker → core` · `catalog → core (types only)` ·
`testkit → core`. **core depends on nothing internal.**

## 2. Core concepts

| Concept | Description |
|---|---|
| **Project** | Directory containing `lam.yaml`. Located by walking up from cwd (like npm). |
| **Asset type** | Reusable definition described by an **Asset manifest** (`specs/04`). Identified by `name@version`. |
| **Asset source** | Where a manifest comes from: `builtin`, `file` (path), `git`, `npm`. |
| **Asset instance** | Entry under `assets:` in lam.yaml: instance name + type ref + parameters (`with`). |
| **Service** | One container inside an asset (an asset may have several, e.g. Service Bus = emulator + SQL). |
| **Outputs** | Typed connection values an instance exposes after it is running (host, port, url, connection string, credentials). |
| **Env templates** | Rules that map outputs into files/vars for the app (dotenv, Spring yaml, JSON). |
| **Plan** | Fully-resolved, interpolated, runtime-agnostic description of what should run. |
| **Runtime** | Pluggable executor that turns a Plan into running containers. v1: docker compose. |
| **State** | Machine-local, git-ignored data in `.lam/` (allocated ports, generated files, snapshot index). |

## 3. Pipeline

```
lam.yaml ──parse+validate──▶ ProjectModel
                               │
          lam.lock ──────────▶ Resolver ──(sources: builtin|file|git|npm)──▶ ResolvedAssets
                               │                                             (manifests + digests)
                               ▼
                           Planner ── params validation, defaults, port allocation,
                               │      interpolation, dependency graph, generated files
                               ▼
                             Plan  (pure data, JSON-serialisable, snapshot-testable)
                               │
                ┌──────────────┼──────────────────┐
                ▼              ▼                  ▼
        Runtime.apply()   EnvRenderer        Exporter (compose, etc.)
        (docker compose)  (.env / spring /
                │          json / shell)
                ▼
          Health waiter ──▶ Hooks (postStart, seed) ──▶ Status
```

Rules:
- **Planner is pure**: given (ProjectModel, ResolvedAssets, State snapshot, host facts) it
  returns a Plan plus a State patch. No I/O. This makes 90% of logic unit-testable.
- **Runtime is the only module that touches Docker.**
- **All external access goes through NetworkGate** from stage 02. Resolver owns remote
  artifacts, Runtime owns image transfers, and mock recording explicitly enables upstream
  traffic. Local Docker, loopback probes and project service traffic are distinct from external
  access. See [offline policy](03-project-file.md#6-offline-and-portable-artifacts).

## 4. Runtime interface (core)

```ts
export interface Runtime {
  readonly id: string;                         // "docker-compose"
  detect(): Promise<RuntimeInfo>;              // version, arch, running?, compose available?
  apply(plan: Plan, opts: ApplyOptions): Promise<ApplyResult>;      // create/update/start
  stop(project: ProjectRef, opts: StopOptions): Promise<void>;     // down (keep volumes by default)
  status(project: ProjectRef): Promise<ServiceStatus[]>;
  logs(project: ProjectRef, opts: LogsOptions): AsyncIterable<LogLine>;
  exec(project: ProjectRef, service: ServiceRef, cmd: string[], opts: ExecOptions): Promise<ExecResult>;
  copyFrom(project: ProjectRef, service: ServiceRef, src: string, destHostPath: string): Promise<void>;
  copyTo(project: ProjectRef, service: ServiceRef, srcHostPath: string, dest: string): Promise<void>;
  volumes: VolumeOps;                          // list, remove, export(tar), import(tar)
  images: ImageOps;                            // has, pull, save(tar), load(tar), digest
}
```

> NOTE (ADR-123): the engine in core orders all work. The runtime offers single steps instead of
> `apply`, `stop` and `status`.

`FakeRuntime` (in testkit) implements this in memory: services "become healthy" after a
configurable number of polls, exec returns scripted results, images are a Set.

### Docker compose driver (v1)

- Renders the Plan to `.lam/compose.yaml` (deterministic key order; snapshot-tested).
- Compose project name: `lam-<projectId>`, where `projectId` is
  `<projectSlug>-<shortHash(projectPath)>` on first use, so two clones of the same repo don't
  collide. It then stays fixed in state (see 03-project-file §4).
- Every container/volume/network gets labels: `dev.lam.project`, `dev.lam.instance`,
  `dev.lam.service`, `dev.lam.asset`, `dev.lam.version`, `dev.lam.path` (project directory).
- Shells out with `execa` to `docker compose -p <name> -f .lam/compose.yaml …`.
  Uses `docker compose ps --format json` and `docker inspect` for status/health.
- Healthchecks: prefer compose-native `healthcheck`; lamctl also performs its own readiness
  probe (TCP / HTTP / exec) defined by the manifest, because some images ship none.
- Resolve and pull missing images explicitly before apply. Set `pull_policy: never` on every managed service, even online. Standalone exports may pull missing locked images.
- Support both Docker image stores. After `docker load`, check whether Docker can resolve the
  locked digest locally. If it cannot, use the verified fallback in 03-project-file §2.

## 5. Networking model

- One user-defined bridge network per project: `lam-<projectId>`.
- Inside the network, services address each other by `<instance>-<service>` hostnames
  (e.g. `bus-sql`). Manifests reference this via `${service.sql.host}`.
- Every exposed port is published on `127.0.0.1` only (never `0.0.0.0`) by default.
- Host ports: reuse an owned pin. Fail with `LAM_E_PORT_IN_USE` for another owner.
  Otherwise prefer the asset's conventional port (5432, 6379…); if busy, allocate the next
  free port in 20000–29999, and **persist** it in `.lam/state.json` so it is stable across
  runs.
- Outputs exist in two flavours: `host` view (for the app on the host: `localhost:<hostPort>`)
  and `internal` view (for other containers: `<instance>-<service>:<containerPort>`).
  Cross-asset references inside manifests use the internal view automatically.

## 6. State & files on disk

```
<project>/
  lam.yaml               committed
  lam.lock               committed
  lam/                   committed, user content: seeds, mocks, custom assets (convention, not required)
  .lam/                  git-ignored (lamctl adds it to .gitignore on init)
    state.json           port allocations, last applied plan hash, instance ids
    compose.yaml         generated
    generated/<instance>/…  files generated from templates/generators (e.g. ServiceBus Config.json)
    snapshots/<instance>/<name>.tar.gz + index.json
    logs/                lamctl's own debug logs
~/.lam/                  user-global
  config.yaml            global settings (default registry list, telemetry=off, cache dir)
  projects.json          known projects: ID and current path (see 03-project-file §4)
  cache/manifests/       locked asset files by source+digest, including built-ins
  cache/images/          saved image tarballs (offline cache)
  registries/<name>/     cloned git registries
```

## 7. Extensibility points

1. **Asset manifests** (declarative YAML) — the main extension point, no code.
2. **Generators** — optional JS module referenced by a manifest to produce complex config
   files from parameters (e.g. Service Bus `Config.json`). The installed CLI authenticates current and historical built-in generators using the release index in spec 04 §5. File, Git and npm generators follow spec 04 §5.
3. **Env formats** — renderers registered in core: `dotenv`, `shell`, `json`,
   `spring-properties`, `spring-yaml`, `dotnet-json`. New ones are a single function.
4. **Runtime drivers** — the `Runtime` interface; only docker-compose ships in v1.

## 8. Concurrency & idempotency

- A project-level lock file (`.lam/lock.pid`, with stale-pid detection) prevents two `lamctl`
  processes mutating the same project simultaneously. Read-only commands don't lock.
- `lamctl up` is idempotent. With matching plan and resources, healthy services, completed hooks and intact generated files, print status and exit 0 in < 1 s on the reference fixture.
- Recreate only services whose effective inputs changed, including generated file bytes, dependency endpoints and pinned images. Preserve unrelated service IDs and data.

## 9. Key libraries (initial; changes need an ADR)

| Need | Choice |
|---|---|
| CLI parsing | `commander` |
| Validation | `zod` (+ `zod-to-json-schema` to publish JSON Schemas for editor support) |
| YAML (comment-preserving edits) | `yaml` (eemeli) — Document API |
| Processes | `execa` |
| Prompts | `@clack/prompts` |
| Colors / spinners | `picocolors`, `ora` (or clack spinner) |
| Archives | `tar` + Node `zlib` (gzip for snapshots on every supported Node version) |
| Tests | `vitest` |
| Build | `tsup` |
| Lint/format | `eslint` (typescript-eslint) + `prettier` |

> NOTE (ADR-111): zod 4 generates JSON Schemas itself, so `zod-to-json-schema` is not used.

> NOTE (ADR-115, ADR-116): `handlebars` is used as a parser only, and colors need no library.

## 10. Reconciliation and recovery

Compare desired, last successfully applied and observed state under the project lock.
Use project identity and resource labels, never names alone. Persist per-service fingerprints,
volume identities, successful hook checkpoints, applied dependency edges and generated file
hashes. Journal pending changes before mutation. Commit success only after readiness, hooks,
requested seeds and env writes complete. A subsequent run re-inspects Docker after interruption,
engine restart, lost state or a stale lock. Never infer a successful operation from a plan hash.

| Observed condition | Required action |
|---|---|
| Service absent, exited or unhealthy | Recreate missing services, start stopped ones and re-probe unhealthy ones. Attempt one bounded restart before returning diagnostics. |
| Existing binding | Reuse an owned binding. Fail early on a foreign pinned port. Reallocate a busy automatic port and refresh dependent outputs. |
| Missing generated file | Regenerate it. Recreate only services needing a remount. Repair absent env files without container churn. |
| Instance deleted or disabled | Full reconciliation stops and removes owned obsolete containers in reverse dependency order. Retain data and snapshots. Scoped operations leave unrelated instances alone. |
| Instance renamed | Show removal plus creation. Preserve old volumes, warn that new storage starts empty and never silently reassign data. |
| Project directory moved | Keep the project identity and volumes. Recreate containers whose bind-mount paths changed. |
| State lost, resources remain | Rebuild ports, volumes and ownership from Docker labels. Treat seed completion as unknown (04 §7). |
| Hook or readiness failure | Stop dependent startup, report failed step and logs, preserve healthy peers. Retry the incomplete step on the next run. |

Start dependencies to readiness before consumers. Run idempotent `postStart` once per
new start or recreation and retry failed hooks on recovery. Run `preStop` before managed
stops, including replacements. Skip it with a notice when its container is not running. A
failed preStop blocks the stop and deletion, unless the user runs `down --force`, which
reports the failure and stops anyway. `--force` never deletes data.
On Ctrl-C cancel outstanding work, clean temporary files and locks, retain recovery metadata
and already started containers, print their names and cleanup instructions, exit 130.
Never remove pre-existing data during recovery. Data operations follow the stricter rules in
[the manifest specification](04-asset-manifest.md#7-data-safety).

`diff`, `up --dry-run`, `doctor` and apply share the same selection and comparison logic.
Read-only previews observe state without changing files, locks, caches, approvals or Docker.
Represent unavailable facts as unresolved with a remediation hint. Recompute before applying.

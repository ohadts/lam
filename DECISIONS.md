# DECISIONS — Architecture Decision Records

Format per entry: **ADR-NNN — Title** · Status (`accepted` | `provisional` | `spec-deviation` | `superseded by ADR-x`) · Context · Decision · Consequences.
ADR-001…ADR-020 were made by the product owner before development. The agent appends from ADR-100 onward.

---

### ADR-001 — Implementation language: TypeScript on Node
**Status:** accepted
**Context:** Distribution via npm ("npm-style"), cross-platform, owner fluent in JS.
**Decision:** TypeScript, ESM, Node ≥ 20, pnpm monorepo.
**Consequences:** Users need Node to install. A standalone binary (Node SEA) is a post-v1 option.

### ADR-002 — Runtime: generate compose, drive `docker compose` v2
**Status:** accepted
**Context:** We need networks, volumes, healthchecks and depends_on. Reimplementing them over the Docker API is costly.
**Decision:** v1 renders `.lam/compose.yaml` and shells out to `docker compose`. All Docker access sits behind the `Runtime` interface.
**Consequences:** Requires the compose v2 plugin. Podman (via podman-compose or its Docker API) can be added later as a driver. `lam export compose` falls out for free.

### ADR-003 — HTTP mocks: WireMock
**Status:** accepted
**Decision:** `http-mock` uses the WireMock container (record/replay, templating, request journal). `openapi-mock` uses Prism.
**Consequences:** Users need a JVM-based image (~200 MB) and none on the host. LAM wraps WireMock's admin API for `lam mock record|replay|requests`.

### ADR-004 — The application runs on the host only (v1)
**Status:** accepted
**Decision:** LAM never containerises the user's app in v1. `lam run -- <cmd>` injects env vars. Outputs default to the host view.
**Consequences:** Kafka and similar must advertise host-reachable listeners. The internal view exists for asset-to-asset wiring.

### ADR-005 — Azure-first cloud coverage; AWS later
**Status:** accepted
**Decision:** v1 ships Azurite, the Service Bus, Event Hubs and Cosmos DB emulators. LocalStack and other AWS assets go in the post-v1 backlog.

### ADR-006 — Native macOS, Windows and Linux from day one
**Status:** accepted
**Decision:** Native Windows (PowerShell/cmd + Docker Desktop) is supported, not only WSL2. CI runs unit and fake-e2e tests on all three OSes; Docker integration runs on Linux CI, with a recorded pre-release smoke run on all three.
**Consequences:** Path, line-ending, signal and port-exclusion rules in specs/06 §2 are mandatory.

### ADR-007 — Ports bound to 127.0.0.1, stable allocation persisted in state
**Status:** accepted

### ADR-008 — Comment-preserving lam.yaml edits (`yaml` Document API)
**Status:** accepted

### ADR-009 — Interpolation: custom safe `${}` language + Handlebars for file templates
**Status:** accepted
**Consequences:** No eval anywhere. Handlebars is a runtime dependency of core.

### ADR-010 — Package naming
**Status:** accepted (details in ADR-174, replaced by ADR-184)
**Decision:** Use the `@lam/*` scope in code. Before publishing (stage 12), check scope availability on npm. If it is taken, switch to a configurable alternative (e.g. `@lamdev/*` or unscoped `lam-cli`). Keep the scope in one constant so the rename is trivial.

### ADR-011 — License Apache-2.0; no telemetry in v1
**Status:** accepted

### ADR-012 — Registries are git repos or npm packages; a hosted registry is a future source type
**Status:** accepted
**Context:** It's a team tool now, a potential product later.
**Decision:** v1 supports `git` and `npm` registry sources behind a `RegistrySource` interface. A hosted registry service (search, verified publishers) is a roadmap item only.

### ADR-013 — EULA-gated images need explicit, recorded acceptance
**Status:** accepted

---
<!-- Agent: append ADR-100+ below this line -->

### ADR-100 — CI runs Node 20 and 22
**Status:** spec-deviation
**Context:** specs/06 §1 says CI also runs Node 22 and 24. specs/06 §2 and stage 00 say Node 20/22.
**Decision:** Matrix of Node 20 and 22, which two of the three sources agree on.
**Consequences:** Adding 24 is a one-line change in `ci.yml`.

### ADR-101 — Where processes may be spawned
**Status:** spec-deviation
**Context:** specs/06 §1 bans `child_process` outside `runtime-docker`, but specs/06 §2 needs it for `lam run`, and stage 00 allows `cli/src/run`. `describeDocker()` must also run `docker info`, and the e2e tests must spawn `lam`.
**Decision:** Lint allows `child_process`/`execa` in `runtime-docker`, `cli/src/run`, `testkit`, `e2e/` and `tests/`. It is banned in `core`, `catalog` and the rest of `cli`, including through `import()`.
**Consequences:** `testkit` is private, and product code cannot import it, so the exception does not reach users.

### ADR-102 — Tooling choices
**Status:** provisional
**Decision:**
- **Versions below latest:** vitest 4, tsup 8, commander 14 and execa 9, because their next majors need Node 22. TypeScript 5.9, because typescript-eslint does not support 7 yet. pnpm 10. Node 20.19 is the minimum, as ESLint 10 needs it.
- **Source resolution:** workspace packages export their TypeScript source under a `lam-source` condition, so lint, typecheck and tests need no build.
- **CLI bundle:** `@lam/cli` bundles its workspace packages into `dist/cli.js` and lists them as devDependencies, so it installs without the other packages being published.
- **Dependency rule:** `no-restricted-imports` rather than dependency-cruiser, whose current major needs Node 22.
- **Repository checks** (lint rules, scripts, CI workflow) live in `tests/repo` and run with `test:unit`.
- **Workflow validation:** GitHub's `@actions/workflow-parser` in tests, and actionlint in CI.

**Consequences:** Third-party runtime dependencies of bundled packages end up inside `dist/cli.js` unless `@lam/cli` lists them itself. `core` cannot use `testkit` in its tests, because that would be a dependency cycle.

### ADR-103 — Features cut from v1 after the spec review
**Status:** accepted (product owner, 2026-12-24)
**Decision:**
- No `doctor --fix`: `up` already regenerates missing files, and mutating commands clear stale locks. `doctor` is read-only.
- No update notifier: it would only have run on `search` and `registry sync`. It moves to the roadmap.
- No writable host mounts: only WireMock recording used them. LAM records with `persist: false` and writes the sanitized files itself.
- No file contents in `lam.lock`, only versions and digests. Embedded copies were unreadable in review, and a tampered copy could carry a matching digest.

**Consequences:** AC-01.14, AC-02.14, AC-05.12, AC-09.11, AC-11.6 and AC-11.11 were rewritten to match. No criterion was removed.

### ADR-104 — Built-in assets come from the installed CLI
**Status:** superseded by ADR-109
**Context:** Without embedded manifests, a CLI upgrade can ship a different built-in than the lock names.
**Options:** Always fail on a difference; always re-lock; decide by manifest version.
**Decision:** Re-lock with a notice within the same major version. Require `lam update` for a new major. Ask for a CLI upgrade when the CLI is older than the lock.
**Consequences:** Teams on mixed CLI versions do not rewrite each other's lock back and forth. CI with `--frozen-lockfile` should pin the CLI version.

### ADR-105 — What "zero external requests" covers
**Status:** accepted (product owner, 2026-12-24)
**Context:** Microsoft documents that the free SQL Server editions, which the Service Bus emulator can depend on, cannot turn off usage data.
**Decision:** LAM and Docker make zero external requests in a prepared `up`. Catalog containers must work with outbound traffic blocked, and each README lists telemetry that cannot be turned off.

### ADR-106 — Running images restored with `docker load`
**Status:** provisional
**Context:** Docker fills in the registry digest only for images pulled by digest (moby/moby#22011). The containerd image store keeps it after a load, but it is the default only on fresh installs of Engine 29 and later.
**Decision:** Verify a loaded image through its saved manifest and config, then run it by image ID or a LAM-owned local tag. The spike in stage 03 picks which one and how to read the config, because the image ID is a config digest on the older store and a manifest digest on the containerd store (moby/moby#45948).

### ADR-107 — npm generators need approval
**Status:** provisional
**Context:** npm generators ran without approval while Git ones needed it, although `node:vm` is not a sandbox.
**Decision:** Only built-in generators are trusted by default: those shipped with the installed CLI, and earlier releases it recognises (ADR-109).

### ADR-108 — Behaviour added to close gaps in the spec review
**Status:** provisional
**Decision:**
- **Identity:** `projectId` is kept in state, so a moved project keeps its data and a copy gets a new ID.
- **Env files:** explicit targets never remove variables of instances that are still running. Profiles do narrow the output.
- **Orphans:** a plain `up` removes undeclared and disabled instances even when a `default` profile applies.
- **Shared providers:** `restart` and `reset` are allowed and restart the consumers.
- **Escape hatches:** `down --force` for a failing `preStop`, and `seed --mark-seeded` for data that is already there.
- **Exit code 8:** a hook or seed action failed.
- **Permissions:** `.lam/` is owner-only, while files mounted into containers stay readable to other users.

### ADR-109 — Built-in release index
**Status:** accepted (product owner, 2026-12-24)
**Context:** ADR-104 re-locked built-ins automatically after a CLI upgrade, which changed committed files and could change behaviour without a request.
**Decision:** The CLI ships an index of the file digests of every released built-in. A locked built-in keeps running unchanged across CLI upgrades, without a trust prompt. Only `lam update` moves it.
**Consequences:** Supersedes ADR-104. A released manifest version can never change its bytes. The CLI must keep supporting old built-in manifests.

### ADR-110 — Details added around the release index and recording
**Status:** provisional
**Decision:**
- **Cache:** locked built-in files are always cached, so a CLI upgrade does not break offline use.
- **Updates:** `lam update` may move a built-in to a new manifest major, after listing the breaking changes and asking.
- **Projects registry:** `projects.json` has its own lock, because all projects share it.
- **Recorded headers:** `Authorization` and `X-Api-Key` are captured by default, and `mockRecord.captureHeaders` adds more. WireMock records no request headers unless told to.

### ADR-111 — Core's first dependencies
**Status:** spec-deviation
**Context:** specs/01 §9 lists `zod` with `zod-to-json-schema`. zod 4 generates JSON Schema itself.
**Decision:** Use zod 4's `z.toJSONSchema` (draft 7, which the YAML language server supports best) and leave `zod-to-json-schema` out. Add `yaml` as listed. Add `semver`, npm's own implementation, for version ranges in references. `tsx` is a development dependency that runs the generator script.
**Consequences:** JSON Schemas cannot express cross-field rules, so editors catch less than LAM does.

### ADR-112 — Manifest details the spec leaves open
**Status:** spec-deviation
**Context:** Writing the schemas and fixtures showed gaps in specs/04.
**Decision:**
- **Port names** are unique per asset, not only per service, because `ports:` in lam.yaml, `${ports.<name>}` and the state file identify a port by that name alone. This is stricter than specs/04 §3.
- **Parameters:** `required` is a boolean at every level, not JSON Schema's list of names. `type` may be a list, because topics accept both `orders-svc` and `{ name: orders-svc }`.
- **`allowLatest`** sits on the service, next to `image`.
- **Actions:** `http` takes `service`, `port`, `method`, `path`, `headers`, `body` and `expectStatus`. `wait` is a duration. Any action may have a `name` for messages.
- **Probe defaults** are the values of the example: interval 1s, timeout 3s, 60 retries.
- **Overlapping container paths** are errors, except a file inside a volume.
- **No value:** `??` also replaces `null`. Without it, a missing or `null` value is an error. Lists and objects inside longer text become JSON.

**Consequences:** Relaxing any of these later does not break existing manifests.

### ADR-113 — lam.yaml is edited as text, checked through the parser
**Status:** spec-deviation
**Context:** specs/03 §1 and ADR-008 ask for the `yaml` Document API. Its output keeps comments but reflows alignment and spacing, which AC-01.3 (byte-compare of untouched regions) does not allow.
**Decision:** Use the Document API's source positions to change only the affected text. Then parse the result and require it to mean exactly what was asked. Fall back to the Document API's own output for layouts the text edit cannot handle, and fail with `LAM_E_EDIT_FAILED` when neither is right, for example below an alias.
**Consequences:** Removing an instance also removes the comment directly above it, and its entries in `profiles`, `env.include` and `env.prefix`.

### ADR-114 — Machine-written files
**Status:** provisional
**Decision:**
- **Unknown fields** are errors in lam.lock, the global config and the release index, and preserved in the state file and projects registry, so an older CLI does not drop what a newer one stored.
- **Lock entries** from Git or npm hold their immutable locator under `git` or `npm`.
- **Version fields:** the global config has an optional `configVersion`, and `projects.json` has `projectsVersion`.
- **Consent:** `acceptedEulas` and `generatorApprovals` are lists with a timestamp, in the global config only.

### ADR-115 — Handlebars as a parser only
**Status:** provisional
**Context:** ADR-009 allows Handlebars with a list of helpers. Its own runtime compiles templates to JavaScript, prints nothing for a missing input unless told otherwise, and cannot tell which output came from a secret.
**Decision:** Use the `handlebars` parser and evaluate the syntax tree in core. A missing input is always an error, output carries the `secret` flag, and only the five helpers exist. `${}` values are inserted as text and never parsed as template code. Parser messages are replaced, because they quote the template.
**Consequences:** `handlebars` becomes a runtime dependency of core. Syntax outside the supported part is rejected by name.

### ADR-116 — Runtime dependencies of the published CLI
**Status:** provisional
**Decision:** `handlebars`, `semver`, `yaml` and `zod` are dependencies of `@lam/cli`, next to `commander`. They are not bundled, because CommonJS packages that call `require` break inside an ES module bundle. Terminal colors are written directly, without `picocolors`.

### ADR-117 — Settings from the environment
**Status:** provisional
**Context:** The spec names only `LAM_OFFLINE` and `LAM_HOME`, while AC-02.17 tests environment precedence in general.
**Decision:** Add `LAM_WAIT_TIMEOUT`, `LAM_BIND_ADDRESS` and `LAM_PORT_RANGE` (`20000-29999`). Every source can turn `offline` on and none can turn it off.

### ADR-118 — What the lock covers
**Status:** provisional
**Decision:**
- **`inputDigest`** covers the reference, the registry's address, the image references and `_requires`. Other parameters do not change which artifacts are used, so changing them leaves the lock alone.
- **Text files of local assets** are hashed and used with `\n` line endings, so that a Git checkout on Windows matches. Files with a NUL byte or invalid UTF-8 stay untouched.
- **Existing pins** are reused when another instance needs the same image reference. A built-in keeps its locked manifest when only the software version changes, as in `postgres@16` → `@17`.
- **A changed registry address** does not yet re-resolve a locked asset. Stage 10 owns registries.

### ADR-119 — Variables and secrets in the plan
**Status:** provisional
**Decision:**
- **`env.include`** limits the automatic variables only. Entries in `env.vars` are always meant.
- **`${env.NAME}`** values count as secret, because LAM cannot know what they hold.
- **Secrets in visible places**, such as image names and mount paths, are errors.
- **Seed paths** must stay inside the project.

### ADR-120 — Install checks the plan, but some problems only warn
**Status:** provisional
**Context:** The second `postgres` always collides with the first until `env.prefix` is set, and the prefix may only name an instance that exists.
**Decision:** `install` plans the new instances and the project. Colliding variables, unresolved expressions and port conflicts of the whole project are warnings then, and errors in `plan` and `up`. Everything else fails before anything is written.

### ADR-121 — No image digests without a real source
**Status:** provisional
**Context:** Stage 02 asks for fixture digests until stage 03 adds the Docker adapter, and never for made-up pins.
**Decision:** `LAM_RUNTIME=fake` reads digests from the JSON file named by `LAM_FAKE_IMAGES`, for LAM's own tests. Without it, locking a new image fails with `LAM_E_RUNTIME_UNAVAILABLE`.
**Consequences:** Between stages 02 and 03, `lam install` cannot add a new image outside tests.

### ADR-122 — How a locked image is found locally
**Status:** provisional
**Context:** specs/03 §2 leaves open which reference works after `docker save` and `docker load`. Tested on 2026-12-24 with `busybox:1.37` (linux/amd64) in disposable `docker:28-dind` engines (28.5.2), one per image store, without network after the export:

| | Classic store (overlay2) | containerd store |
|---|---|---|
| `repo@<platform digest>` after pulling the tag | not found | not found |
| `repo@<platform digest>` after pulling that digest | found | found |
| `repo@<digest>` after save, remove, load (archive from either store) | not found | not found |
| Image ID | digest of the config | digest of the manifest |
| Image ID after loading an archive of the classic store | config digest | digest of a rewritten manifest, not the locked one |
| Compose with a LAM-owned tag or the image ID and `pull_policy: never` | works | works |
| Reading the config digest | the image ID | `manifest.json` in the output of `docker save` |

**Decision:**
- Images are pulled as `repo@<platform digest>`, and containers use that reference while Docker knows it.
- `save` first tags the image `lam.local/<repo>:<digest>`. Saving by digest alone loses the name.
- An image found only by that tag must have the locked digest as its ID, or the config named by the locked manifest. Containers then use its image ID. Anything else is `LAM_E_DIGEST_MISMATCH`.
- The original manifest is cached at `cache/images/manifests/<digest>.json` when pulling, and checked against its digest when read.
**Consequences:** Stage 09 must put these manifests into bundles. Without them, an archive from the classic store cannot be verified on the containerd store.

### ADR-123 — The runtime carries out single steps
**Status:** spec-deviation
**Context:** specs/01 §4 has `apply` and `stop` in the runtime. Ordering, hooks, recovery and the journal would then live in the driver and be missing from tests with `FakeRuntime`.
**Decision:** The engine in core decides and orders. A runtime offers `detect`, `observe`, `prepare`, `create`, `start`, `stop`, `remove`, `logs`, `exec`, `copyTo`, `copyFrom`, image operations and removal of networks and volumes. Export and import of volumes follow in stage 06.

### ADR-124 — The CLI depends on execa
**Status:** provisional
**Decision:** The Docker driver runs the Docker CLI with `execa`, as specs/01 §4 says. It is a dependency of the published package, external like the others in ADR-116.

### ADR-125 — What LAM creates itself, and what Compose does
**Status:** provisional
**Decision:**
- LAM creates the network and volumes and declares them `external`. Compose offers to delete a volume whose definition changed.
- Compose only creates containers, a dependency level at a time. LAM stops and removes them, so that `preStop` always runs first.
- Bind sources are relative to `.lam/compose.yaml`. Only the `dev.lam.path` label depends on the machine. Two more labels hold the fingerprint of a service and the data compatibility of a volume.
- An `exec` probe becomes a Compose healthcheck for display, every 30 s. LAM's own probes decide.
- `resources.memory` is advisory (specs/04 §1) and sets no limit.

### ADR-126 — Details of recovery
**Status:** provisional
**Decision:**
- The `preStop` steps of running containers are kept in `state.json`, with their secrets, so that `down` works when `lam.yaml` changed. The file is private, like `compose.yaml`.
- `postStart` progress belongs to the current run of an instance's containers and replaces `completedHooks`. Any new start runs the steps again.
- A service that existed before and is not ready gets five attempts, one restart, and then its full budget.
- A log probe counts lines since the end of the previous run. Docker sets the start time after launching the process, so the first lines may be older.
- `install` into a running project leaves changed neighbours alone. The next `up` applies them.
- Data without a declared `compatibility` belongs to its exact image digest.
- A project whose state is lost is recognised by the path in `projects.json`, then by Docker labels with that path. Several candidates are an error.

### ADR-127 — Install needs Docker
**Status:** provisional
**Context:** specs/02 says that `install` prefetches required images even with `--no-up`. This ends the interim state of ADR-121; the fake image file remains for tests.
**Decision:** `install`, also with `--frozen-lockfile`, asks Docker for its platform and images and exits 4 when it does not run. `uninstall` works without Docker when the state knows no containers or data of the instance. `export compose` never needs it.

### ADR-128 — Env formats
**Status:** provisional
**Decision:**
- **dotenv** quotes only values that need it, because Spring reads such files as properties and `docker --env-file` knows no quotes. Single quotes come first, then double quotes. For the rest (`'` together with `"`, `$` or `\` in a value that needs quotes) npm dotenv and Docker Compose contradict each other; LAM follows Compose.
- **shell** leaves out names that shells cannot export. In `env.outputs` the file extension selects the shell, so that the file does not depend on who runs `lam up`.
- **spring-yaml** quotes every string, because Spring reads YAML 1.1. When `a` and `a.b` both have values, `a.b` stays one key. **dotnet-json** does the same with `:`.
- `lam run` injects the `dotenv` variables.

### ADR-129 — Who owns an env file
**Status:** provisional
**Context:** specs/03 §1 forbids overwriting tracked or unowned files without consent.
**Decision:**
- A file belongs to LAM when it starts with LAM's header or has the digest recorded in `state.json` (`envFiles`). JSON has no comments, so it relies on the digest.
- Replacing any other file, or one that Git tracks, needs a yes or `--yes`. This is checked before containers change.
- LAM adds a line to the project's `.gitignore` when Git does not ignore the file already. It asks `git` when it is installed.
- `uninstall` only updates files that exist and belong to LAM. `down` leaves them alone, because ports stay the same.
- Outputs cannot point at `lam.yaml`, `lam.lock`, `.lam/`, `.git/`, `.gitignore` or `.gitattributes`.

### ADR-130 — Which instances the variables describe
**Status:** provisional
**Decision:**
- After `up`, `restart` and `install`: the selected instances and all others that run, limited to the members of a `--profile` given explicitly.
- `env`, `outputs` and `run --no-up` also describe selected instances that are stopped, with their pinned or last ports and a notice. Without Docker the state file is enough. Instances that never ran are left out.
- After `uninstall`: the instances that run, or all that ever ran when none does.

### ADR-131 — How `lam run` starts programs and passes on signals
**Status:** spec-deviation
**Context:** specs/06 §2 asks for `shell: true` for `.cmd` files. Node does not escape arguments then, so `a&b` would run `b`.
**Decision:**
- execa finds `.cmd` files and runs them through `cmd.exe` with escaped arguments, without `shell: true`.
- When LAM is connected to a terminal, Ctrl-C reaches the program directly. LAM does not send it again, because many programs quit at once on the second one. Without a terminal LAM forwards it. Other signals are always forwarded.
- Windows has no signals to forward, so there LAM ends the process tree with `taskkill /T /F`.
- LAM waits for the program however long it takes.
- `pg` is a development dependency, for the test that connects to PostgreSQL.

### ADR-132 — How requirements are met
**Status:** provisional
**Context:** specs/04 §4 leaves open when LAM brings a provider of its own and what the application sees of it.
**Decision:**
- In this order: the instance named in `_requires`; the only enabled instance of the asset; a private instance, if the manifest says `autoInstall: true`. Otherwise the command fails, also when several instances would do.
- A private instance is called `<instance>-<alias>` and uses the defaults of its asset. It is in `lam.lock` with `managedBy`, never in `lam.yaml`. `lam list` shows it below its owner.
- Private instances add no variables to the application. `lam outputs` still works for them.
- Requirements of disabled instances are not checked.
- `down`, `uninstall` and `down --profile` refuse to take away a provider that a running instance uses. `uninstall` also refuses while an enabled instance in `lam.yaml` requires it, unless the project cannot be resolved offline.
- When a provider is replaced, its running consumers are replaced too, and join the selection if they were not part of it.

### ADR-133 — Generators
**Status:** provisional
**Context:** specs/04 §5 does not say how generated files get into a container, or what an approval belongs to.
**Decision:**
- A `files[]` entry has a third form, `generated: <path>`, which names a file the generator returned. A file nobody returned is an error.
- `env` applies to every service. A name the manifest also sets is an error. If the asset has a secret parameter with a value, everything the generator returned counts as secret.
- The module has one `export default` and no imports. It gets JSON and returns JSON. `Date`, `Math.random`, promises and `console` are missing, so that equal input gives equal files and nothing runs after the call.
- An approval names the source (path, or Git/npm location without version) and a digest over the manifest and all its files. It is written to `~/.lam/config.yaml`, keeping comments there.
- A dry run with `--allow-generators` runs the code but stores nothing.
- The vm context limits accidents. It is not a sandbox, which is why approval comes first.

### ADR-134 — Host ports and optional mounts in manifests
**Status:** spec-deviation
**Context:** Kafka announces its own address, so its container has to know the host port. It also needs separate ports for the host and for containers. Keycloak imports a realm only if the project has one.
**Decision:**
- `service.<svc>.hostPorts.<name>` is the published port in both views.
- A port may have `internal`, the port other containers use when it differs from the published one.
- A mount whose source is exactly one parameter without a value is left out.
- A mount may lie inside a volume, as files already could.

### ADR-135 — MinIO image
**Status:** spec-deviation
**Context:** specs/05 names `minio/minio`. MinIO no longer publishes images: neither Docker Hub nor quay.io has them.
**Decision:** Use `pgsty/minio`, a maintained community build for amd64 and arm64 of the same source, pinned to a release tag. The digest in `lam.lock` pins the content. The README of the asset says so.

### ADR-136 — Image tags in the catalog
**Status:** provisional
**Context:** specs/05 asks for minor or patch tags, while its table has `postgres:<v>-alpine` and `@16` selects a major version.
**Decision:** Assets whose version the user selects use the tag of that release series (`postgres:16-alpine`, `mysql:8.4`, `mongo:7.0`). The others are pinned to a minor or patch tag. `lam.lock` pins the digest in both cases, so a project does not change until `lam update`.

### ADR-137 — Release index
**Status:** provisional
**Decision:** `packages/catalog/release-index.json` lists the digests of every released built-in and is bundled into the CLI. `pnpm generate` updates entries of the version in development and refuses to change those of earlier ones. A test fails when the file is out of date.

### ADR-138 — Conformance tests
**Status:** provisional
**Decision:**
- `test.spec.ts` of each asset runs in two vitest projects: steps 1–2 in `unit`, steps 3, 4 and 7 in `integration`. The plan snapshot is `fixtures/plan.json`.
- The harness in testkit uses core and gets the runtime from the caller. Assets that keep data are also stopped and started again, to see that the data survives.
- Test files and fixtures are not published.
- `pg`, `mysql2`, `mongodb`, `ioredis`, `amqplib`, `kafkajs`, `minio` and `nodemailer` are development dependencies of the catalog.

### ADR-139 — Spring property names
**Status:** provisional
**Context:** Spring Boot 4 renamed `spring.data.mongodb.uri` to `spring.mongodb.uri`.
**Decision:** Assets use the names of Spring Boot 4.2 and Spring Cloud AWS 4.2, recorded in `packages/catalog/spring-properties.json`, which a test compares with the manifests. MongoDB sets both names, so that Spring Boot 3 works too.

### ADR-140 — tar
**Status:** superseded by ADR-175
**Decision:** `tar` 7 is a runtime dependency of core and the CLI. It packs and safely unpacks snapshots without a program on the host; version 8 needs Node.js 22.

### ADR-141 — When a seed runs
**Status:** provisional
**Context:** Volume names repeat after a reset, so a name does not tell whether the data is the same.
**Decision:**
- The runtime gives each new volume a random label, `dev.lam.volume-id`. The state records the seed status together with these ids. Instances without volumes use their container ids.
- Seeds run after the `postStart` hooks and before consumers start. The step about to run is saved first, so an interruption counts as an incomplete seed. Consumers of an incomplete instance are not started.
- A seed step whose source is not given is skipped. Assets first delete seed files of an earlier run in the container.
- The seed hash covers relative paths and contents after line ending normalisation.
- Missing or empty seed content is an error only when the seed is about to run.
- `lam seed` starts the selection like `lam up`.

### ADR-142 — Snapshot format
**Status:** provisional
**Context:** specs/04 §7 asks for one indexed set with hashes. The spec does not say how volumes are read, nor whether a dump may move between engine versions.
**Decision:**
- `.lam/snapshots/<instance>/<name>.tar.gz` holds one file per volume or one dump. `index.json` next to it lists name, time, size, digests, strategy, asset, versions and seed state.
- Volumes are copied with `tar` in a container of `busybox:1.37`, pinned by digest, without network access. `lam pull` and bundles (stage 09) have to include this image.
- Exec dumps may be restored into another engine version. Volume copies need the same compatibility value. `--force` only overrides the manifest major version.
- An exec snapshot needs a running instance.
- Names are compared without regard to case, and names Windows reserves are refused.

### ADR-143 — Restore through staging volumes
**Status:** provisional
**Decision:**
- A restore fills new volumes with names of their own. Dumps are loaded by a container without published ports, project init scripts or seeds.
- `state.json` records the original volumes while the instance is tried with the new ones. A failure or the next command after an interruption goes back to them. Volumes left behind are named in a warning, never deleted without asking.
- Originals are deleted after the instance is ready, as confirmed. Consumers start last.

### ADR-144 — Interrupted deletions and new error codes
**Status:** provisional
**Decision:**
- Before volumes are deleted, `state.json` lists them. If only a part of them is left afterwards, the instance is blocked with `LAM_E_DATA_INCOMPLETE` until a confirmed `lam reset`. This also applies to `down --volumes` and `uninstall --purge`.
- `lam reset` checks configuration, seed content and images before it deletes anything, and also resets private instances of its targets. Shared providers keep their data.
- New codes: `LAM_E_DATA_INCOMPLETE` (7), `LAM_E_SNAPSHOT_EXISTS` (7), `LAM_E_SNAPSHOT_FAILED` (8), `LAM_E_SNAPSHOT_NOT_FOUND` (2), `LAM_E_SNAPSHOT_CORRUPT` (3).

### ADR-145 — Conformance steps 5 and 6
**Status:** provisional
**Decision:** Steps 5 and 6 run in the `integration` project next to 3, 4 and 7 (ADR-138). The test of an asset either gives its seed files and a way to destroy data, or a reason why the step does not apply; the harness then checks that the manifest declares no seed or volumes. Docker tests run at most eight files at a time and unit tests six. More make single tests so slow that they exceed the limits of specs/06, without finishing sooner. Test processes share the image digests they looked up for a day, in the temporary directory, because Docker Hub limits anonymous lookups; CI starts without them and always asks.

### ADR-146 — Additions to the manifest format for mocks
**Status:** spec-deviation
**Context:** specs/05 asks for folders that LAM creates, variables named after the instance, and mounted API descriptions. specs/04 has no fields for them.
**Decision:**
- `mounts[].create: true` lets LAM create a missing folder in the project. A preview does not create it.
- `${lam.mocksDir}` is `lam/mocks/<instance>`. Names in `env` blocks may contain `${instance.envName}` or `${instance.name}`.
- `files[].openapi` names a parameter with a path or URL and mounts the description as a folder, main file `openapi.json`, with all references pointing into it.

### ADR-147 — API descriptions from the internet
**Status:** spec-deviation
**Context:** specs/03 locks files of an asset in `files[]`. A description belongs to an instance, not to its asset.
**Decision:**
- Each downloaded document is stored in `.lam/cache/specs` by digest and listed for its instance as `specs: [{ url, digest }]` in lam.lock.
- Locked and cached means no request. When the cached copy is missing, the download must have the locked digest, otherwise `LAM_E_DIGEST_MISMATCH`.
- `lam update [instance…]` downloads them again and accepts changes. Stage 10 adds newer asset versions to this command.
- Addresses with a user name or password are refused, since they would be committed. Limits: 200 documents, 20 MB each.
- Problems with a description in the project only stop the instance that uses it.

### ADR-148 — Prism always validates requests
**Status:** spec-deviation
**Context:** Prism 5 answers 422 to invalid requests with and without `--errors`. Its image is published for amd64 only.
**Decision:** With `validateRequests: false`, LAM removes parameters, request bodies and security from its copy of the description. The manifest declares `linux/amd64` only.

### ADR-149 — What a recording keeps
**Status:** provisional
**Decision:**
- Secrets are recognised by names (a built-in list plus `mockRecord.redact`, without regard to case) and by typical formats. Every secret found is then removed everywhere else in the recording. If one would remain, nothing is written.
- JSON is edited in its original text, so number formats and white space survive. Numbers become `0` and booleans `false`.
- Secret predicates only require that the field is present. All others are exact, including the order of lists.
- Refused with `LAM_E_RECORDING_UNSAFE`: binary requests and uploads, markup, CSV or YAML with a secret field, unknown binary answers, and secrets in the path. Pictures, sound, video and fonts are accepted.
- Requests that only differ in secrets collapse into the newest, with a warning.
- Bodies over 2 KB, binary ones and those with `{{` get their own file with templating turned off. File names contain a hash of the request matcher.
- Recorded stubs have a priority number near 100, so hand-written ones win.

### ADR-150 — Life of a recording
**Status:** provisional
**Decision:**
- `state.json` says `record` before the proxy starts and `replay` only after WireMock has dropped it. Every command that changes the project settles recordings first: offline, or after the container was stopped or replaced, the recording is discarded with a warning.
- `lam mock replay` without a recording only makes WireMock read its files again.
- New code `LAM_E_RECORDING_STATE` (7).
- A target on `localhost` is reached as `host.docker.internal`. On Linux every service gets `extra_hosts` for this name; Docker Desktop has it built in.

### ADR-151 — Diff of unmatched requests
**Status:** provisional
**Context:** WireMock returns the closest stubs without saying what differs.
**Decision:** LAM asks WireMock about each predicate of the closest stub alone, and compares JSON bodies field by field. The result passes the same redaction as recordings, with `••••`.

### ADR-152 — The release index before the first release
**Status:** provisional
**Context:** The index protects digests that a published CLI shipped. Nothing has been published, yet every manifest edit asked for a new version.
**Decision:** Until 1.0.0 is published, the index is rebuilt from the current manifests, so assets stay at 1.0.0. From then on entries only get added. First use: the health check of `rabbitmq` could create the Erlang cookie as root before the server did, which then failed to start.

### ADR-153 — How licences are asked for
**Status:** accepted
**Context:** ADR-013 wants explicit, recorded acceptance. Open were refusal, CI, `--yes` and dry runs.
**Decision:** `install` and every command that may start containers check the selected instances, private ones included, after resolving the assets and before downloading an image. A terminal is asked once per ID, and only `y` or `yes` counts. `--json` never asks. `LAM_ACCEPT_EULA` counts for one run and is not stored, so that a variable in a shell profile does not turn into a recorded answer. `--yes` never accepts. `up --dry-run` lists missing licences as a problem; read-only commands do not check.

### ADR-154 — `dockerMemory` and `exports` in manifests
**Status:** accepted
**Context:** Service Bus and Cosmos have minimum requirements for the whole Docker machine, which `resources.memory` of a service does not express. `lam outputs <inst> cert` needs a file from a container, and outputs are only text.
**Decision:** `spec.dockerMemory` is what Docker should have; LAM warns when a new instance is created with less (10 % tolerance, because Docker Desktop reports less than its setting). Microsoft documents 2 GB for Service Bus and Event Hubs, and specs/05 asks for 4 GB with SQL Server; Cosmos has no documented minimum, so 3 GB is an estimate. `spec.exports.<name>: { service, path, description }` names a file; `lam outputs <instance> <name>` copies it to `.lam/exports/<instance>/` and prints the path. A path works with `keytool` in every shell, while redirecting a certificate breaks it in Windows PowerShell 5.1.

### ADR-155 — Azurite entities are created inside its container
**Status:** accepted
**Options:** SharedKey requests in core; a helper container with the Azure CLI; a script in the Azurite container, which has Node.js.
**Decision:** A mounted script of about 90 lines, run by a postStart `exec` hook. Core stays free of Azure code, nothing more is downloaded, and it works the same offline. The account key in it is the published development key.

### ADR-156 — Azure emulator facts as of 2026-12-25
**Status:** accepted
**Sources:** the emulator pages on learn.microsoft.com, both installer repositories, the image registries and the published `spring-cloud-azure-autoconfigure` 7.6.0.
- Service Bus: `servicebus-emulator:2.0.1` (amd64, arm64) with `mssql/server:2022` (amd64 only; the installer repository still names Azure SQL Edge, which is retired). Config at `/ServiceBus_Emulator/ConfigFiles/Config.json`, AMQP 5672, `GET :5300/health`. Namespace name fixed to `sbemulatorns`; 50 queues and topics; time to live at most one hour. Nothing persists over a restart.
- Event Hubs: `eventhubs-emulator:2.2.1` (amd64, arm64), needs blob and table storage. Config at `/Eventhubs_Emulator/ConfigFiles/Config.json`, AMQP 5672, Kafka 9092 (SASL PLAIN without TLS), `GET :5300/health`. 1–10 hubs, 32 partitions, 20 consumer groups.
- Azurite 3.38.0 (amd64, arm64), MIT.
- Cosmos: `azure-cosmos-emulator:vnext-EN20261123` (amd64, arm64). Gateway 8081, explorer 1234, probes on 8080 (`/ready`). Usage data is on by default (`ENABLE_TELEMETRY`). Java and .NET need https. The image contains licence terms that using it accepts, so `azure-cosmos` has a `spec.eula` too, which the specs did not foresee.
- Connection strings carry the literal key `SAS_KEY_VALUE`; ports may be part of `Endpoint`.
- Property names: `spring.cloud.azure.{servicebus,eventhubs}.connection-string`, `…storage.{blob,queue}.{connection-string,endpoint}`, `…cosmos.{endpoint,key,connection-mode,endpoint-discovery-enabled}`.

### ADR-157 — Tests that need a licence
**Status:** accepted
**Context:** The stage 08 tests for Service Bus, Event Hubs and Cosmos need licences of Microsoft. No person had accepted them when the stage was built, and LAM's tests must not do that for anyone.
**Decision:** These tests are written, and skipped unless `LAM_ACCEPT_EULA` names the licence. The criteria stay open and the stage is `done (human-pending)`, as for AC-12.6. Whoever accepts runs `LAM_ACCEPT_EULA=azure-service-bus,azure-event-hubs,azure-cosmos LAM_TEST_DOCKER=required pnpm test:integration` and records the result. The example project is also tested with Service Bus disabled, which needs no licence.

### ADR-158 — Noticing that there is no network
**Status:** accepted
**Context:** A pull without a network can hang for minutes. A slow network must not be mistaken for none.
**Decision:**
- The gate tests the host of a request with a TCP connection (1.5 s) only after a second without progress, or after a download failed. If the host cannot be reached, it cancels the request and reports `LAM_E_OFFLINE_REQUIRED`. Each host is tested once per command. While offline nothing is tested.
- Names are resolved with the cancellable resolver of Node.js first. A stuck lookup of the operating system keeps the process alive for 5 s and more, even after `process.exit`. The operating system, which also knows the hosts file, is asked once a DNS server has answered.
- `HTTPS_PROXY` and `NO_PROXY` count for images only, since LAM's own downloads do not use a proxy.
- Lint rules keep network modules out of everything but `core/src/net` and three files that talk to local ports, and downloads outside of `gate.request`.

### ADR-159 — Format of bundles and cached images
**Status:** accepted
**Decision:**
- A bundle is an uncompressed tar: `bundle.json` first, then `lam.lock`, files by digest and image archives. `bundle.json` lists every file with size and digest, and every image with the manifest of its platform. It is read by an own reader for plain tar files; no dependency was added.
- Trust comes only from the `lam.lock` of the checkout and the release index of the installed CLI. `bundle load` checks the inventory, the lock, the assets, and in each image archive the manifest, the configuration and every layer, before anything is written or given to Docker.
- `lam bundle` got `--all-platforms` as well, which AC-09.9 needs.
- An archive in `~/.lam/cache/images` has a `.json` file beside it with the reference, platform and manifest. `cache prune` asks for confirmation as other deletions do, and stops if the lock of a known project cannot be read.

### ADR-160 — Proof that nothing goes out
**Status:** accepted
**Context:** AC-09.2 asks for an isolated Linux host whose traffic is attributed to LAM, Docker or a container.
**Decision:** The test runs in a privileged `docker:dind` container, so it needs no special CI host. nftables drops everything that leaves through `eth0` and notes new connections: from the user who runs LAM, from the daemon, and forwarded from containers. Docker forwards the DNS queries of containers itself, so its containers get a nameserver of their own (`--dns`), a local program that writes down names and never answers. Before the measurement, one deliberate attempt of each kind proves that the instruments work.
- The example runs without Service Bus, whose licence nobody accepts for the tests (ADR-157).
- Nested machines get images through a pull-through cache on this computer, because Docker Hub allows 100 anonymous downloads in an hour.

### ADR-161 — What doctor calls a failure
**Status:** accepted
**Decision:** A check fails when it would stop `lam up`: Docker, `lam.yaml`, the lock, licences, foreign ports, and images while offline. Its error code decides the exit code of `lam doctor`. Low memory, a full disk, a wrong clock, missing generated files, missing images while online, another running LAM process and a lock file left by one that is gone are warnings, since they pass or the next command copes with them. The clock is compared with that of Docker, never with a server.

### ADR-162 — User in the URL of Redis
**Status:** accepted
**Context:** `redis://:password@host` is rejected by `redis-cli` 8 (`WRONGPASS`), which sends the empty user.
**Decision:** The URL names `default`, the user Redis applies `requirepass` to.

### ADR-163 — Git and npm assets
**Status:** accepted
**Decision:**
- LAM runs the `git` and `npm` of the user through two narrow adapters in `packages/cli/src/run`, always with argument arrays. So access rights, proxies and company registries need no settings in LAM. No dependency was added.
- `~/.lam/registries` holds bare copies, named after the repository and a hash of its address rather than after the registry, because two projects may use one name for different places. Direct Git references share them. Files are read with `git ls-tree` and `cat-file`; nothing is checked out, hooks and file system monitors are off, and links are refused.
- `RegistrySource` returns loaded assets and sends its requests through the gate itself, since a local copy needs none. `install` fetches the newest state and falls back to the copy with a warning when the network is missing.
- A locked commit that only an old copy still has keeps working there. A fresh copy without it gives `LAM_E_LOCK_MISMATCH`.
- Release packages of built-ins are read the same way: `npm pack` without scripts, only the indexed files, each compared with the release index.

### ADR-164 — What `lam update` moves
**Status:** accepted
**Context:** The specs name manifest versions only. A project also needs a way to get a newer build of `postgres:16-alpine`.
**Decision:** `update` renews everything the reference of an instance leads to: the asset, its images, API descriptions, and the private instances it owns. It asks before a new major version unless a changed range, tag or `@manifest:` pin in `lam.yaml` asked for it. The comparison lists parameters and outputs that are gone or changed; all other differences are printed before.

### ADR-165 — Checks for assets
**Status:** accepted
**Decision:** The "test stub" of `lam asset new` is `<name>.test.yaml`, which `lam asset test` reads: parameters, commands that prepare and destroy data, and checks in the form of readiness probes. The test runs the normal commands in a temporary project with a temporary `LAM_HOME` that copies the user's settings, accepted licences and cache folder. So an approval given for a test is not remembered.
- `validate` plans without looking up images and never runs a generator; it says so instead of showing the plan.

### ADR-166 — Scope of `lam registry`
**Status:** accepted
**Decision:** Without `--global` the commands only deal with `lam.yaml`; `list` mentions global registries that apply as well. `add` fetches first and writes nothing when that fails. `remove` refuses while an instance names the registry. `sync` has nothing to do for npm, whose packages are looked up when needed.

### ADR-167 — The orders service of the example
**Status:** accepted
**Decision:** The service is in `examples/` itself, since `lam.yaml` there writes to `src/main/resources`. It uses Spring Boot 4.1 and the plain Azure clients, with the property names LAM writes. The bean for Service Bus only exists when its connection string does, so the example can be tried before anyone accepts the licence.
- `DELETE /orders/{id}` asks the mock for a refund that nobody recorded. That is the unmatched request of the acceptance flow.
- The flow runs in nested Linux machines with a JDK, so it needs neither JDK nor Maven on the host. Maven's downloads are in a volume of the tests, which also serves the machine without a network. Service Bus takes part when `LAM_ACCEPT_EULA` names it (ADR-157).
- The table `orders` got the column `correlation_id`.

### ADR-168 — MongoDB waits for its port
**Status:** accepted
**Context:** One run of the test suite ended with `Address already in use` (exit code 48) inside a new MongoDB container. The image prepares data with a temporary server and then starts the real one; under load the first can still hold the port. The failure could be forced by holding the port, but did not come back in 60 normal starts.
**Decision:** The asset starts `mongod` through a small script that first waits up to 10 s until nothing answers on the port.

### ADR-169 — `@clack/prompts` for the list of assets
**Status:** accepted
**Decision:** `lam init --interactive` uses `@clack/prompts`, which specs/01 names. It is loaded only when the list is shown, so other commands do not get slower.

### ADR-170 — VitePress for the documentation site
**Status:** accepted
**Decision:** VitePress 1 builds `docs/`; it is a development dependency only. The pages stay normal Markdown that also reads well on GitHub. The reference pages are generated by `pnpm generate` and committed, like `docs/errors.md`, and a test compares them with the program.

### ADR-171 — What `lam import compose` leaves to the user
**Status:** provisional
**Context:** A Compose file can say much that LAM has no word for, and values can come from the shell or from `.env`.
**Decision:** The conversion covers images, commands, environment, ports, volumes, read-only mounts and health checks. Everything else is listed before anything is written. Values from outside the file are not looked up, because they may be secret and `lam.yaml` is committed; defaults such as `${NAME:-x}` are used. Services that are built from source are left out, since that is what `lam run` is for.

### ADR-172 — Missing `--` in PowerShell
**Status:** accepted
**Context:** npm starts global programs in PowerShell through a script, and PowerShell removes `--` from the arguments of scripts. `lam exec db -- psql -U lam` arrived as `exec db psql -U lam` and failed with an unknown flag.
**Decision:** LAM puts the separator back in front of the program that `run` and `exec` start, on every system. Flags of LAM therefore have to come before the name of the program, as with `docker exec` and `npx`.

### ADR-173 — Stats for `lam status --watch`
**Status:** accepted
**Decision:** The `Runtime` interface gets `stats`, which runs `docker stats --no-stream`. It takes one to two seconds, so the view measures in the background and shows the last known values. Without a terminal the table is printed every five seconds.

### ADR-174 — The npm scope before the first release
**Status:** superseded by ADR-184
**Context:** ADR-010 asks whether `@lam` is free. On 2026-12-26 npm answered for the organization `lam` as it does for existing ones without public packages; names nobody has give "Scope not found". `@lam/cli` does not exist. Who owns the organization cannot be seen without signing in.
**Decision:** The code keeps `@lam/cli`. Publishing needs the owner of the scope, so nothing can go wrong silently, and the release checklist puts this question first. If the scope belongs to someone else, it is replaced before the first release, because the address of the schemas in new files (`unpkg.com/@lam/cli`) would lead to their package.

### ADR-175 — Snapshots without the `tar` package
**Status:** accepted
**Context:** `pnpm audit` reported 22 problems in `tar` 7, several of them about links that leave the folder. Version 8 fixes them but needs Node.js 22, and LAM supports 20.
**Decision:** Snapshots use the reader and writer for plain tar files that bundles already have, with gzip from Node.js. It accepts regular files with the names and sizes from the index and nothing else. Snapshots made before can still be read. `pnpm audit --prod` runs in CI. Two development tools get newer versions of `vite` and `esbuild` through overrides; reports about `minio`, a client in tests, stay open because no fixed version exists.

### ADR-176 — Development dependencies for the release
**Status:** accepted
**Decision:** `fast-check` for random input, `@vitest/coverage-v8` for the limits on coverage, `@changesets/cli` for versions and changelog. None is part of the package.

### ADR-177 — What is packed and what is compared
**Status:** accepted
**Context:** `npm pack` leaves the version names of the pnpm workspace in `package.json`. `pnpm pack` resolves them, but orders files differently each time, so that two archives of the same files have different digests.
**Decision:** The package is made with `pnpm pack` and published as that file. The gate and the smoke results use a digest over names and contents. The index of built-in assets is a file in the package, which can be compared with an earlier release without running it.

### ADR-178 — The gate of a release
**Status:** accepted
**Decision:** `scripts/release/gate.ts` refuses a tag unless four recorded smoke runs were done with the package to be published, every stage is `done`, every criterion is ticked, and every criterion has a test that passed in the runs of that tag. A test that was skipped everywhere counts as missing. So the tests of Microsoft's emulators have to run, which needs a person to accept their licenses. AC-12.6 is the only criterion without a test, since the runs themselves are its proof.

### ADR-179 — Remains of a power cut
**Status:** accepted
**Context:** A computer switched off during `lam restore` kept an unpacked copy of the database in `.lam/snapshots` for good.
**Decision:** When LAM takes the lock of a project, it deletes temporary files and folders of its own naming scheme whose process is gone, in the project folder and in `.lam`. Caches and generated files are cleaned when the next one is written.

### ADR-180 — Kafka clients of Event Hubs
**Status:** accepted
**Context:** The emulator answers a Kafka client with the address from the connection string in its password. With `connectionString`, which has the port for AMQP, clients signed in and then lost the connection.
**Decision:** A further output `kafkaConnectionString` has the port for Kafka, and `AZURE_EVENTHUBS_KAFKA_CONNECTION_STRING` passes it on.

### ADR-181 — The certificate of Cosmos DB
**Status:** accepted
**Context:** `/data/cosmosdev.crt` belongs to the database inside the emulator. The gateway serves `/scripts/certs/domain.crt`, which is part of the image, together with its private key and that of its root.
**Decision:** LAM exports the served certificate and not the root: it is valid for localhost only, and cannot vouch for other sites. The documentation puts it into a truststore of the project and says that everyone has the same one. It expires a year after the image was built, so the image has to be raised before that.

### ADR-182 — Tests that measure time
**Status:** accepted
**Context:** With Service Bus, the first start of the example took 36 s on a quiet computer and 68 s next to seven other test files. The limit of 60 s is for LAM, not for the test run.
**Decision:** AC-11.8 and AC-12.3 are in `*.timed.test.ts` files, which `pnpm test:integration` runs one at a time after everything else. The limits stay as they are.

### ADR-183 — Unit tests on slow disks
**Status:** spec-deviation
**Context:** specs/06 §3 gives a unit test 5 s. LAM waits until each file is on the disk, up to 63 times in one test. That takes milliseconds on a developer's computer, but on the Windows machines of GitHub tests that need 0.2 to 1.3 s here did not finish in 5 s.
**Decision:** The limit stays 5 s on a developer's computer and is 20 s where `CI` is set. The Windows jobs keep temporary files in the runner's own folder, which is usually on a faster disk. LAM keeps waiting for the disk: that is what protects files in a power cut.

### ADR-184 — The product is called lamctl
**Status:** accepted (replaces ADR-174 and the naming in ADR-010)
**Context:** The npm organization `lam` belongs to someone else, and the npm package `lam` installs a command `lam` of its own. The user decided on 2026-12-26 to use `lamctl` for the package, the command and the product. On that day npm had no package with this name. Nothing had been published.
**Decision:** `npm install --global lamctl` installs the command `lamctl`. The short prefix `lam` stays in everything that belongs to a project or a computer: `lam.yaml`, `lam.lock`, `lam/`, `.lam/`, `.env.lam`, `application-lam.yml` and its profile, `~/.lam`, `LAM_*`, `LAM_E_*`, `lam.dev/v1`, `dev.lam.*`, the names of containers and volumes, npm packages named `lam-asset-*`, the reserved instance name, and the default user of the databases. So existing projects and their data keep working. The private packages of this repository stay `@lam/*`. The specs and stages use the new name throughout; entries in this file and in PROGRESS.md from before keep the old one.

### ADR-185 — Docker tests on small machines
**Status:** accepted
**Context:** On GitHub, with four cores and eight test files at a time, an `up` without changes took 1.5 and 2.4 s, and the traffic test did not finish in 5 minutes. Both pass on a developer's computer.
**Decision:** The two measurements of AC-03.5 move to a `*.timed.test.ts` file, which runs alone (as in ADR-182); the limit of one second on Linux stays. GitHub runs four files at a time. The traffic tests may take 10 minutes, which only guards against hanging.

### ADR-186 — The time limit of generators on busy computers
**Status:** accepted
**Context:** specs/04 §5 gives a generator 100 ms. That is clock time, so a generator that needs one millisecond can miss it while the computer is busy with something else. A Windows run on GitHub most likely failed for this reason: `up` ended with exit code 3, which `LAM_E_GENERATOR_TIMEOUT` has, in a test that passes otherwise.
**Decision:** The limit stays. Generators are pure, so one that misses it runs again, and is refused after the third time. An endless loop is still stopped after about 0.3 s.

### ADR-187 — Files that are blocked while they are read
**Status:** accepted
**Context:** After ADR-186 the same test failed on Windows at GitHub again, with exit code 3, so a slow generator was not the whole cause. 19,000 runs on a developer's computer, some on two cores, did not show it, and the test hid the message. specs/06 §2 asks for a retry when Windows blocks a file, but LAM did so only for writing. A blocked read ends with `LAM_E_FILE_UNREADABLE` or "does not exist", which have that exit code.
**Decision:** Reading project files, assets and the manifest cache is tried again for `EPERM`, `EBUSY` and `EACCES`, like writing. The test now shows the message, in case the cause is another one.

### ADR-188 — Nested Docker machines that stop at once
**Status:** accepted
**Context:** In one run on GitHub two of the machines that the Docker tests start stopped within seconds. They were started with `--rm`, so their logs were gone.
**Decision:** They keep their log until the test removes them. One that stops while it is starting prints the log and is started once more. This concerns the test machines only, never what LAM starts.

### ADR-189 — YAML values that contain themselves
**Status:** accepted
**Context:** YAML allows an alias inside the value it refers to, as in `&a { b: *a }`. The library then gives data without an end, and `lamctl` crashed with a stack overflow. The random tests of AC-12.1 found it in a release run on GitHub.
**Decision:** Such a file is refused with `LAM_E_YAML_SYNTAX` at the position of the alias; an API description with `LAM_E_SCHEMA_INVALID`, like its other mistakes. This holds for lam.yaml, asset manifests, the global configuration and imported Compose files. No file that lamctl reads has a use for it. Other aliases work as before.

### ADR-190 — Generators that do not get their turn
**Status:** spec-deviation
**Context:** The test that ADR-187 made print its message failed once more on Windows at GitHub: `LAM_E_GENERATOR_TIMEOUT` after three attempts, for an empty generator. So the cause was the time limit after all, not a blocked file, and three attempts (ADR-186) are not enough. With three busy programs on the same core, a trivial generator missed its 100 ms up to 62 times in a row, and used at most 16 ms of processor time in each.
**Decision:** lamctl looks at the processor time. With less than 50 ms the generator hardly ran: it runs again with twice the time, until the limit has passed 5 s. Otherwise it did run, and is refused after the third time, as before. The message names the processor time. With eight busy programs on the core no trivial generator failed any more, and an endless one was stopped after about 6 s; on a free computer it takes about 0.4 s. The repeated reads of ADR-187 stay, because specs/06 §2 asks for them.

### ADR-191 — macOS checks run on a self-hosted runner
**Status:** spec-deviation
**Context:** specs/06 §2 asks for `macos-latest`. Jobs for it fail on GitHub while they wait for a runner. The owner registered a macOS (ARM64) runner of their own.
**Decision:** The matrix uses `self-hosted` in place of `macos-latest`. Ubuntu and Windows stay on GitHub's runners.
**Consequences:** macOS jobs, and so a release, wait while that computer is offline. The repository is public, so workflows of pull requests from forks must need approval for all external contributors.

### ADR-192 — Images for Intel on ARM computers
**Status:** accepted
**Context:** specs/04 §1 wants a warning when an image does not exist for the computer, and the documentation promised emulation. In the first smoke run on Apple silicon, `lamctl install azure-service-bus` was refused with `LAM_E_PLATFORM_UNSUPPORTED`, because SQL Server only exists for amd64.
**Decision:** On `linux/arm64`, an image without a variant of its own is used in its `linux/amd64` variant. `install`, `pull` and `doctor` say so. Docker pulls and starts such an image by its digest without being told the platform; tried the other way round, with an arm64 image on amd64. An image that only exists for arm64 stays refused on amd64, where emulation is often missing. `lam.lock` keeps its format and records only what exists.

### ADR-193 — The digest of a package ignores the order of dependencies
**Status:** accepted
**Context:** `pnpm pack` writes the packages of the workspace into `devDependencies` in a random order. Ten packs of the same build gave three different orders, so the digest of ADR-177 changed as well, and the gate could have refused a release although nothing differed.
**Decision:** For the digest, the dependencies in `package.json` are sorted. Everything else still counts. The package itself is not changed. Digests shown by runs before this decision cannot be compared with later ones; the digest of a downloaded package can be calculated again.

### ADR-194 — Releases are published without a token
**Status:** accepted
**Context:** npm plans to end publishing with tokens that bypass two-factor authentication on 2027-02-28, and such a token can publish every package of its owner. Trusted publishing could only be set up once the package existed.
**Decision:** The `publish` job identifies itself to npm with GitHub's OIDC token, from `release.yml` and the environment `npm`. It uses Node 24, whose npm is new enough; the package is still built with Node 22. The workflow publishes directly, not through npm's staged publishing: the gate has checked everything, and the environment can ask for an approval.
**Consequences:** The publisher expires unless it publishes within two days, so it is set up right before the next release. Until then the change cannot be tried.

### ADR-195 — A start page in front of the documentation
**Status:** accepted
**Context:** The site opened with the table of contents of the documentation. Visitors who do not know lamctl need to see first what it is, whom it is for and what it saves.
**Decision:** `docs/public/index.html` is the start of the site, one HTML file without a build step or a new dependency. The documentation begins at `/docs`; the addresses of all other pages stay. The page loads its fonts from Google Fonts, which concerns visitors of the site only, not lamctl. A test checks its commands, its assets and its links.
**Consequences:** The costs on the page are Azure list prices of 2026-12-30 and name that date. They have to be looked up again from time to time.

### ADR-196 — Actions are pinned to commits
**Status:** accepted
**Context:** The workflows used actions by tags such as `v7`, which their owners, or somebody who took over their account, can move to other code. One of these workflows publishes to npm, and the macOS jobs run on a computer of the owner (ADR-191).
**Decision:** Actions from outside are named by commit, with the version as a comment; a test checks it. Dependabot proposes newer ones once a week in one pull request, a week after their release at the earliest. It does not touch npm packages, because several are held back on purpose (ADR-102). The steps that install pnpm, Node.js and the dependencies are in `.github/actions/setup`, so that they are pinned in one place.
**Considered and left out:** Skipping CI when only documentation changed, because tests check the documentation and Markdown files. Letting older runs on `main` finish, because CI deploys nothing; the workflows that do are never cancelled. The template for registries keeps tags, because its users may have nothing that updates commits.

# 04 — Asset manifest (`*.lam.yaml`, `kind: Asset`)

An asset manifest is the reusable definition of an asset type. Built-in catalog assets,
registry assets and project-local custom assets all use exactly this format. It must be
possible to define a useful asset **without writing code**.

A JSON Schema generated from the zod schema is published at
`packages/core/schema/asset.v1.json` and referenced via
`# yaml-language-server: $schema=…` in scaffolded files, so editors autocomplete it.

## 1. Full example

```yaml
# yaml-language-server: $schema=https://unpkg.com/lamctl@1/schema/asset.v1.json
apiVersion: lam.dev/v1
kind: Asset
metadata:
  name: postgres                     # [a-z][a-z0-9-]*
  version: 1.2.0                     # semver of THIS MANIFEST (not of postgres)
  title: PostgreSQL
  description: Relational database.
  tags: [database, sql]
  homepage: https://www.postgresql.org
  license: PostgreSQL               # license of the upstream image/software, shown in `lamctl info`
  maintainers: [lam-core]

spec:
  versionParam: version              # enables `postgres@16` shorthand
  platforms: [linux/amd64, linux/arm64]   # images available for; doctor warns otherwise

  parameters:                        # JSON-Schema subset (type, default, enum, items, properties, description, minimum, maximum, pattern, required, secret)
    version:   { type: string, default: "16", enum: ["14", "15", "16", "17"] }
    user:      { type: string, default: lam }
    password:  { type: string, default: lam, secret: true }   # secret: masked in output unless --show-secrets
    databases: { type: array, items: { type: string, pattern: "^[a-zA-Z_][a-zA-Z0-9_]*$" }, default: [app] }
    extensions: { type: array, items: { type: string }, default: [] }

  services:
    main:                            # service name, unique within asset
      image: "postgres:${params.version}-alpine"
      env:
        POSTGRES_USER: "${params.user}"
        POSTGRES_PASSWORD: "${params.password}"
        POSTGRES_DB: "${params.databases[0]}"
      command: []                    # optional override
      ports:
        - name: postgres             # referenced by lam.yaml `ports:` and ${ports.postgres}
          container: 5432
          preferredHost: 5432
          protocol: tcp
      volumes:
        - name: data                 # becomes a named docker volume, labelled; snapshot target
          path: /var/lib/postgresql/data
      files:                         # files/dirs mounted read-only into the container
        - target: /docker-entrypoint-initdb.d/00-lam-databases.sql
          template: |                # inline template, rendered by the planner into .lam/generated
            {{#each params.databases}}{{#unless @first}}CREATE DATABASE "{{this}}";{{/unless}}{{/each}}
            {{#each params.extensions}}CREATE EXTENSION IF NOT EXISTS "{{this}}";{{/each}}
      readiness:                     # lamctl's own probe (in addition to any image HEALTHCHECK)
        exec: ["pg_isready", "-U", "${params.user}", "-d", "${params.databases[0]}"]
        interval: 1s
        timeout: 3s
        retries: 60
      resources:                     # advisory; doctor checks Docker's memory allotment
        memory: 256Mi
      dependsOn: []                  # other services in THIS asset; readiness-gated

  outputs:                           # evaluated per view: host (app on host) / internal (other containers)
    host:      "${service.main.host}"
    port:      "${service.main.ports.postgres}"
    user:      "${params.user}"
    password:  { value: "${params.password}", secret: true }
    database:  "${params.databases[0]}"
    url:       "postgresql://${params.user}:${params.password}@${outputs.host}:${outputs.port}/${outputs.database}"
    jdbcUrl:   "jdbc:postgresql://${outputs.host}:${outputs.port}/${outputs.database}"

  env:                               # default app-facing variables per format
    common:                          # used by dotenv/shell/json unless a format overrides
      DATABASE_URL: "${outputs.url}"
      PGHOST: "${outputs.host}"
      PGPORT: "${outputs.port}"
      PGUSER: "${outputs.user}"
      PGPASSWORD: "${outputs.password}"
      PGDATABASE: "${outputs.database}"
    spring:                          # used by spring-properties / spring-yaml
      spring.datasource.url: "${outputs.jdbcUrl}"
      spring.datasource.username: "${outputs.user}"
      spring.datasource.password: "${outputs.password}"
    dotnet:
      ConnectionStrings:Default: "Host=${outputs.host};Port=${outputs.port};Database=${outputs.database};Username=${outputs.user};Password=${outputs.password}"

  shell:                             # used by `lamctl shell`
    service: main
    command: ["psql", "-U", "${params.user}", "-d", "${params.databases[0]}"]

  ui: null                           # or { service, port, path } — used by `lamctl open`

  data:
    seed:                            # how project-provided seed content is applied
      accepts:
        sql: { kind: directory, glob: "*.sql" }
      run:
        - copyTo: { service: main, from: "${seed.sql}", to: /tmp/lam-seed }
        - exec:
            service: main
            command: ["sh", "-c", "for f in /tmp/lam-seed/*.sql; do psql -v ON_ERROR_STOP=1 -U ${params.user} -d ${params.databases[0]} -f \"$f\" || exit 1; done"]
    snapshot:                        # optional logical dump; if absent, volume tar is used
      strategy: exec
      dump:                          # roles first (minus the one the image creates), then each database
        service: main
        command:
          - sh
          - -ec
          - |
            set -o pipefail
            bootstrap=$(printf '%s' "$POSTGRES_USER" | sed 's/"/""/g')
            pg_dumpall -U "$POSTGRES_USER" --roles-only --quote-all-identifiers |
              grep -vxF "CREATE ROLE \"$bootstrap\";"
            psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d template1 -Atc "SELECT datname FROM pg_database WHERE NOT datistemplate" |
              while IFS= read -r db; do
                pg_dump -U "$POSTGRES_USER" --clean --if-exists --create -- "$db" || exit 1
              done
        stdoutTo: dump.sql
      restore:                       # must exit non-zero on any error; runs against a fresh volume (§7)
        service: main
        command: ["psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "${params.user}", "-d", "template1"]
        stdinFrom: dump.sql

  hooks:
    postStart: []                    # list of actions (exec | copyTo | http | wait), run after readiness on start/recreation
    preStop: []

  generator: null                    # optional: path to JS module (trusted sources only, see §5)
```

### Field notes

> NOTE (ADR-154): `spec.dockerMemory` and `spec.exports` were added.

- **`files[]`** entries take exactly one of:
  - `source: ./relative/path` — a file or directory relative to the manifest, copied verbatim (no templating);
  - `template: |` — `${}` interpolation, then Handlebars. Write `\{{` to emit a literal `{{` (needed
    when the target is itself a template, e.g. WireMock response templating).
  > NOTE (ADR-133): a third form, `generated: path`, takes a file returned by the generator.
> NOTE (ADR-146): `files[]` also accepts `openapi`, `mounts[]` accepts `create`, and names in
> `env` blocks may contain the name of the instance.

- **`mounts[]`** (per service) entries declare `source` (project-relative, usually from a path
  parameter) and `target` (absolute container path). Always read-only, like `files[]`; there is
  no writable host mount. Validate after interpolation. The source must exist before apply.
  Apply spec 06 containment rules. Reject duplicate or overlapping targets.
  > NOTE (ADR-134): a mount whose source is one unset parameter is left out, and a mount may lie inside a volume.
- **`eula`** under `spec` contains required `id`, `url` and `text` strings when present.
  Check acceptance before pulling or starting a gated image, including managed dependencies.
- **`readiness`** accepts one probe kind or `allOf` with a nonempty list of single probes.
  All must succeed for the same container generation within the shared timing budget.
  Ignore lines from previous starts and reset probe results on restart. Probe kinds include
  - `exec: [cmd…]` — exit code 0 = ready;
  - `tcp: { port: <portName> }` — connect succeeds;
  - `http: { port: <portName>, path: /health, expectStatus: 200 }` — run from the host against the published port;
  - `log: { pattern: "<regex>" }` — matches a container log line (for images with no better signal);
  - timing: `interval`, `timeout`, `retries`, `startPeriod`.

## 2. Interpolation language

A deliberately small, safe language. **No `eval`, no arbitrary JS.** Implemented in core
with its own tokenizer/parser; fully unit-tested.

- Syntax: `${path}` inside strings. A string that is exactly one `${…}` keeps the value's
  type (number, array); otherwise the result is stringified.
- Path roots available in a manifest:
  - `params.*` — validated parameters with defaults applied.
  - `ports.<name>` — container port number.
  - `service.<svc>.host` / `service.<svc>.ports.<name>` — view-dependent:
    host view → `127.0.0.1` / allocated host port; internal view → `<instance>-<svc>` / container port.
    > NOTE (ADR-134): `service.<svc>.hostPorts.<name>` is the host port in both views, and a port may set `internal`.
  - `outputs.*` — other outputs of the same asset (DAG; cycles are a validation error).
  - `requires.<alias>.outputs.*` — the selected provider's outputs (connection string, key…), always internal view. Secret outputs stay secret.
  - `requires.<alias>.service.<name>.host` and `.ports.<name>` — selected provider's internal endpoints.
  - `seed.*` — paths provided by the instance's `seed:` block (host absolute paths).
  - `instance.name`, `project.name`, `project.dir`, `lam.generatedDir`.
  - `assets.<instance>.outputs.*` — **only** in lam.yaml. Manifests use `requires.<alias>` instead, because they cannot know instance names.
  - `env.NAME` — host environment variable (lam.yaml only; never in manifests, to keep assets portable).
- Index access `a[0]`, defaulting `${params.x ?? "fallback"}`, and filters
  `${params.name | upper}` with a fixed filter set: `upper, lower, json, base64, urlencode, join(",")`.
- `$${` escapes a literal `${`.
- Templates in `files[].template` use **Handlebars** (logic-less, helpers whitelist: `each`,
  `if`, `unless`, `json`, `eq`) — interpolation `${}` is applied first, then Handlebars.
  See ADR-009 for the Handlebars dependency.

## 3. Validation (`lamctl asset validate`)

Schema-level (zod) plus semantic checks:
- every `${…}` reference resolves for default parameters;
- port and volume names unique per service; service names unique;
  > NOTE (ADR-112): port names are unique per asset.
- `dependsOn` graph acyclic; outputs graph acyclic;
- `secret: true` outputs and derived values are masked in `lamctl info` unless explicitly revealed;
- images use explicit tags (no implicit `latest` unless `allowLatest: true` with a warning);
- at least one readiness probe per service that exposes ports;
- `files[].template` renders for default params.

## 4. Cross-asset dependencies

```yaml
spec:
  requires:
    - as: storage                     # local alias
      asset: azurite                  # asset type that must be present in the project…
      autoInstall: true               # …or lamctl adds a hidden managed instance `<instance>-storage`
  services:
    main:
      env:
        BLOB_SERVER: "${requires.storage.service.blob.host}"
```

- Managed dependency instances are shown in `lamctl list` as `bus-storage (managed by bus)` and
  are removed with their parent.
- Users can satisfy a requirement with an existing instance via lam.yaml:
  `with: { _requires: { storage: shared-azurite } }`.

## 5. Generators (escape hatch for complex config)

Some upstream emulators need a large config file derived from parameters (Azure Service
Bus `Config.json`, Event Hubs `Config.json`, WireMock settings). For these, a manifest may set
`generator: ./generator.mjs` exporting:

```ts
export default function generate(ctx: GeneratorContext): GeneratorResult
// ctx: { params, instance, project, ports }  — read-only, plain data
// returns: { files: Array<{ path: string; content: string }>, env?: Record<string,string> }
```

- Pure function contract: no I/O, no network, no process access. Run in a `node:vm` context
  with a timeout (100 ms) and no `require`. This is defence-in-depth, not a sandbox.
  > NOTE (ADR-190): the time is longer when the computer was too busy to run the generator.
- Allowed by default only for `builtin` sources. `file`/`git`/`npm` sources need
  `--allow-generators` after review. Record the source and full content digest in the lock
  and the user's consent in `LAM_HOME`. Require both to match. Changed generator bytes,
  referenced inputs or source identity invalidate consent. A teammate opts in independently.
  Only the installed CLI can grant built-in trust. A lock entry cannot claim it.
  Never load untrusted modules to inspect them. The VM limits execution time only.
  Validate generated paths and env keys as strictly as declarative ones.

### Built-in release index

Ship a cumulative digest index with the CLI, generated from the current catalog and verified
prior release artifacts. Key entries by asset name and manifest version. Bind the canonical
manifest digest, generator digest, every referenced file path and digest, and the release
package name and exact version together. A package cannot contain its own checksum, so the
index holds none; trust rests on the per-file digests. Fail the release if an existing
identity changes bytes.
Keep the current and historical entries independent of project files and bundle metadata.

Resolve an older locked definition from the verified cache, bundle or indexed package.
Extract only declared data files, with lifecycle scripts disabled. Check the entire set
before loading any generator. Refuse missing, extra or changed executable inputs. Only a
built-in reference resolved through this index receives implicit trust. A matching filename,
copied digest or identical generator in a file, Git or npm asset never bypasses approval.

## 6. Versioning rules

- `metadata.version` is semver for the manifest. Breaking changes to parameters or outputs
  → major bump. lam.lock records it.
- `apiVersion: lam.dev/v1` is the manifest *format* version. Unknown apiVersion → error
  with "upgrade lamctl" hint.

## 7. Data safety

For the PostgreSQL example, initialize staging with the same bootstrap role and suppress
project init scripts and seeds. Skip only that role's creation statement. Preserve grants
and attributes. Run the restore from `template1` so the dump can replace `postgres`.
Discard partial dumps on any failed subprocess. A SQL error must keep staging out of service.
Verify these commands on the pinned image in stage 06 before accepting the example.

Track seed completion against the actual volume identity and content hash. Mark complete
only after every action succeeds. A skipped seed stays pending. A replaced empty volume
gets its initial seed even when old state remains. Never guess whether a non-idempotent
script succeeded:
- Data exists but completion is unknown (e.g. `.lam/` was deleted): start normally, do not
  seed, and warn. Offer `seed --mark-seeded`, `seed --force` or a confirmed reset.
- A seed failed partway: do not replay it. Report the failed step and exit with
  `LAM_E_SEED_INCOMPLETE` until one of the same three commands resolves it.

`seed --mark-seeded` records the observed volume identities and current seed hash as a
manual acknowledgment. Execute no hooks, scripts or data changes. Reject `--force` with
`--mark-seeded` and refuse to acknowledge missing or ambiguous volumes.

Record the engine version and storage compatibility identifier for persistent services.
A manifest may declare `data.compatibility` as a nonempty interpolated string (e.g. `postgres-${params.version}` for a major-version parameter). Default to
the locked image identity when no compatibility rule exists. Before reattaching data to an
incompatible engine, block startup and give backup, migration and reset instructions.
Manifest version alone is insufficient. Never migrate or wipe user data implicitly.

Use a consistent logical dump or quiesce writers and stop all services sharing volumes
before archiving. Capture all volumes in one indexed set with hashes, versions, seed state,
strategy and timestamp. Publish via temporary files and atomic rename only on success.
`--all` uses one name across instances and reports partial failures. It makes no
cross-database transactional guarantee. Explicitly identify stateless targets as skipped.
> NOTE (ADR-142): dumps made by the tools of an engine may be restored into another engine version, which is the migration path. Copied volumes may not.
> NOTE (ADR-143): a restore fills new volumes, and the original ones stay until the instance works with those.

Validate integrity, complete volume set, compatibility and space before modifying anything.
`--force` may override manifest-major mismatch only. Restore into fresh staging volumes and
keep the originals until verified. Docker cannot rename volumes, so state maps each logical
volume to its current Docker volume. A restore command must exit non-zero on any error.
Suppress auto-seed during restore. Verify
the complete set before returning the service to users. On failure stop affected services,
keep original data recoverable and report recovery steps. Journal reset/restore phases
across interruption. Resume only with explicit confirmation for remaining destructive work.

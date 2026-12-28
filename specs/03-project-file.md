# 03 — Project file (`lam.yaml`), lockfile (`lam.lock`), state (`.lam/state.json`)

## 1. `lam.yaml`

Committed. Human-edited and machine-edited (lamctl must preserve comments, key order and
formatting when it edits — use the `yaml` Document API, never re-serialise from scratch).
> NOTE (ADR-113): edits use the source positions of the Document API and change only the affected text.

```yaml
lamVersion: 1                      # required; schema version of this file
name: orders-service               # required; [a-z0-9-], used in compose project name

registries:                        # optional; project-level registries in addition to ~/.lam/config.yaml
  team: git+https://github.com/acme/lam-assets.git

assets:                            # map: instance name -> instance spec
  db:                              # instance name: [a-z][a-z0-9-]{0,30}
    use: postgres@16               # asset ref (see §3)
    with:                          # parameters, validated against the manifest's parameter schema
      databases: [orders, orders_test]
      user: app
      password: app
    ports:                         # optional host-port pins, keyed by the manifest's port names
      postgres: 5432
    seed:                          # optional, overrides/extends the manifest's default seed source
      sql: ./lam/db/init           # directory of *.sql files run in lexical order
    enabled: true                  # optional; false keeps it declared but never started

  cache:
    use: redis@7

  bus:
    use: azure-service-bus
    with:
      queues: [orders.created, orders.cancelled]
      topics:
        - name: payments
          subscriptions: [orders-svc]

  payments-api:
    use: http-mock
    with:
      mappings: ./lam/mocks/payments
      recordTarget: https://sandbox.payments.example.com

  legacy-crm:
    use: ./lam/assets/legacy-crm.lam.yaml   # file-based custom asset

  customer-profile:
    use: team/customer-profile@^2           # from the "team" registry

env:
  outputs:                         # files lamctl writes on `lamctl up` / `lamctl env --write`
    - format: dotenv
      path: .env.lam
    - format: spring-yaml
      path: src/main/resources/application-lam.yml
  vars:                            # extra / overriding vars; values may interpolate outputs
    SPRING_PROFILES_ACTIVE: lam
    ORDERS_DB_URL: "jdbc:postgresql://${assets.db.outputs.host}:${assets.db.outputs.port}/orders"
  include: [db, cache, bus, payments-api]   # optional; default = all enabled instances
  prefix: {}                       # optional; per-instance prefix for auto-generated var names

profiles:                          # optional named subsets, used with --profile
  minimal: [db, cache]
  full: [db, cache, bus, payments-api, legacy-crm, customer-profile]

settings:                          # optional; overrides of ~/.lam/config.yaml for this project
  offline: false
  waitTimeout: 180s
  bindAddress: 127.0.0.1
  portRange: [20000, 29999]

mockRecord:
  stripHeaders: [X-Correlation-Id]  # additions to mandatory volatile headers
  redact: ['api[_-]?key', 'token'] # additional case-insensitive field patterns
  captureHeaders: [X-Tenant-Token] # request headers to require on replay, besides Authorization and X-Api-Key
```

### Configuration and validation

Use explicit CLI options over environment overrides, then project settings, global settings
in `LAM_HOME/config.yaml` (default `~/.lam/config.yaml`), then defaults. Any offline
request wins. Global config includes registries, cache directory, accepted EULA IDs
and local generator approvals. Validate per-source paths,
port ranges and timeouts before planning. `mockRecord` augments mandatory protections.
Validate redaction patterns before recording. `init` and env output creation ensure every
generated env path is ignored, including Spring files. Refuse to overwrite tracked or
unowned content without explicit consent and explain how to remove it from version control.

### Validation rules (zod + semantic)

- Instance names unique; must not collide with reserved words (`lam`, `all`, `self`).
- `use` must parse as an asset ref.
- `with` validated against the resolved manifest's `parameters` (after resolution). Unknown
  keys → error `LAM_E_PARAM_UNKNOWN` listing valid keys (with "did you mean").
- `ports` keys must be port names declared by the manifest.
- Interpolations in `env.vars` may only reference `assets.<instance>.outputs.<key>` and
  `env.<NAME>` (host env). Unknown refs are validation errors, not runtime errors.
- Profiles reference existing instances.

### Auto-generated env var names

Each manifest declares `env` defaults per format (see 04). When the same var name would be
produced by two instances (e.g. two postgres instances both producing `DATABASE_URL`), the
planner fails with `LAM_E_ENV_COLLISION` and suggests `env.prefix: { reporting-db: REPORTING_ }`.
With a prefix, every auto-generated var for that instance is prefixed (`REPORTING_DATABASE_URL`).

## 2. `lam.lock`

Committed. Machine-written only. Deterministic (sorted keys, stable formatting), YAML.
The excerpt abbreviates digests.

```yaml
lockVersion: 1
assets:
  db:
    ref: postgres@16
    source: builtin
    inputDigest: sha256:…
    files: [{ path: asset.lam.yaml, digest: 'sha256:…' }]
    manifest:
      name: postgres
      version: 1.2.0               # manifest version (semver)
      digest: sha256:…             # hash of canonicalised manifest
    images:
      main:
        ref: postgres:16.4-alpine
        digests: { linux/amd64: 'sha256:…', linux/arm64: 'sha256:…' }
  legacy-crm:
    ref: ./lam/assets/legacy-crm.lam.yaml
    source: file
    inputDigest: sha256:…
    files: [{ path: legacy-crm.lam.yaml, digest: 'sha256:…' }]
    manifest: { name: legacy-crm, version: 0.1.0, digest: sha256:… }
    images: { main: { ref: acme/legacy-crm-stub:3, digests: { linux/amd64: 'sha256:…' } } }
```

Rules:
- `lamctl install` with no args installs exactly what the lock says (`npm ci` semantics) if the
  lock matches lam.yaml; otherwise re-resolves only the mismatching instances.
- A `file` source whose content digest changed is re-locked automatically on `up` with a
  one-line notice (file assets are local; no surprise there).
- A `git`/`npm` source digest mismatch on fetch → `LAM_E_LOCK_MISMATCH` (supply-chain guard);
  `lamctl update <instance>` is the explicit way to accept new content.

> NOTE (ADR-147): API descriptions from a URL are locked per instance as `specs: [{ url, digest }]`.

- Every service and helper image has a tag and a `digests` map by target platform.
  Prefer `ref@digest` for the selected platform. Never trust a tag alone.
  Resolve supported platforms at lock time and verify the local image identity before use.
  Cache immutable image metadata alongside archives. Reject an unsupported platform explicitly.
- Images restored with `docker load` may have no registry digest (older Docker image store).
  Capture the original platform manifest bytes during online resolution. Carry them through
  cache save/load and bundle export/import. Before import, verify the platform manifest
  against the locked platform digest and the archived config against that manifest. Reject
  missing or inconsistent metadata. After import, confirm that the loaded image has the
  verified config. Its image ID equals the config digest only on the older store. The
  containerd store reports a manifest digest instead, which may differ from the locked one
  if the archive was saved on another store. The stage 03 spike settles how to read the
  config on each store. If digest lookup fails, use the loaded image's own ID or a lamctl-owned
  tag, rechecked immediately before apply. Never use the upstream tag alone.
  The plan hash uses the locked digest, whichever reference is rendered. Exports keep `ref@digest`.
> NOTE (ADR-122): after a load neither store finds `ref@digest`. lamctl uses its own tag to find the
> image, verifies it, and runs the image ID.

- Lock entries include a canonical resolution-input hash (`inputDigest`), immutable source locator (Git commit
  or exact package version and integrity), manifest version and digest, and sorted relative
  paths and content hashes for generators, referenced files and cached URL specifications.
  Use `files[]` with `path` and `digest`. The lock holds hashes only, never file contents,
  host credentials, machine paths or user data. File assets use committed sources.
- Resolve locked built-ins by exact name, manifest version and digest. Use the installed
  catalog first. For earlier releases use the installed release index (spec 04 §5) to verify
  cached or bundled artifacts, including generators. This preserves image pins and allows
  `up` and frozen installs across CLI upgrades without changing the lock or asking for trust.
  A missing historical artifact can be fetched from the indexed release through NetworkGate
  on a cache miss. Offline misses exit 6 with a `lamctl pull` hint. An older CLI that lacks the
  requested release asks for an upgrade. Reject unknown identities or changed bytes with
  `LAM_E_LOCK_MISMATCH`. Only explicit `update` selects a newer built-in version (ADR-109).
- `install`, `pull` and `up` copy the locked built-in files into the cache, even when they
  match the installed catalog. A prepared project then still starts offline after a CLI upgrade.
- A built-in ref such as `postgres@16` sets a parameter, not a manifest range, so `update` may
  cross a manifest major. List removed or changed parameters and outputs and confirm first.
  Fail before writing if the instance's parameters are no longer valid. An `@manifest:` pin
  is never crossed.
- Fresh `up` with no lock resolves and writes it online or from complete verified cache.
  Compare inputs per instance, including transitive dependencies. Preserve unaffected pins
  byte-for-byte, even if upstream tags moved. Re-lock changed local content with a notice.
  Changed remote bytes for a locked identity fail until explicit `update`. A tag moving
  cannot silently replace a locked image. `update` stays within the declared range.
  Frozen installs and previews never repair a lock. Write atomically after verification.
> NOTE (ADR-118): text files of local assets are hashed with `\n` line endings, and `inputDigest`
> covers only inputs that select artifacts.

- Approval scope is distinct from artifact integrity. A checkout must never grant permission
  to execute changed code solely through a committed flag.

## 3. Asset ref grammar

```
ref        := file | git | npm | named
file       := ("./" | "../" | "/") path ".lam.yaml"
git        := "git+" url ["#" subpath] ["@" gitref]
npm        := "npm:" package ["@" semverRange]
named      := [registry "/"] name ["@" (semverRange | tag)]
```

- Unqualified names prefer built-ins. Project registry definitions shadow global definitions
  with the same registry key. Multiple distinct matching registries require qualification.
  Resolve qualified names only against the specified registry.
- For builtin assets, `@16` style refs mean **parameter shortcut** for the asset's
  `versionParam` (e.g. postgres declares `versionParam: version`), *not* the manifest version.
  Manifest version can be pinned with `@manifest:1.2.0` (rare). Record this in docs clearly.

## 4. `.lam/state.json`

Git-ignored. Machine-local.

```json
{
  "stateVersion": 1,
  "projectId": "orders-service-3f9a2c",
  "projectPath": "/work/orders-service",
  "runtime": "docker-compose",
  "ports": { "db.postgres": 5432, "payments-api.http": 20001 },
  "lastApplied": { "planHash": "sha256:…", "at": "2026-11-24T09:00:00Z" },
  "instances": {
    "db": { "seededAt": "2026-11-24T09:00:05Z", "seedHash": "sha256:…" }
  },
  "services": {}, "volumes": {}, "generatedFiles": {}, "pendingOperation": null,
  "mocks": { "payments-api": { "mode": "replay" } }
}
```

Corrupt or unknown-version state → back it up to `state.json.bak-<ts>`, start fresh, warn.

`projectId` is created by the first mutating command and then reused. State also records the
project path (`projectPath`). When the current path differs from the recorded one:
- the old path no longer holds this project → it was moved: keep the ID and update the path;
- the old path still holds it → this is a copy: give the copy a new ID and fresh state, with a notice.

Record the current canonical path and project ID in `LAM_HOME/projects.json` on successful
apply, updating the association after a move. When `.lam/` is missing, recover by that
association and matching Docker labels before falling back to the original path-derived
ID. If the original ID is positively associated with a moved live project, allocate a fresh
ID to a new clone at its vacated path. Check labels before any reuse. On ambiguity,
stop with a conflict before attaching or deleting resources. `clean` checks the current
association before classifying an old path label as abandoned. Read-only commands inspect
these records without writing them.

All projects share `projects.json`, so the project lock does not protect it. Update it under
its own short lock, re-reading before an atomic write. Back up a corrupt file and treat it as
missing.

## 5. Selection and dependencies

Resolve `enabled`, explicit targets and profiles in the planner before allocating resources.
`up`, `run`, `env`, `diff` and dry runs use the named profile or the declared `default`
when no targets are supplied. Explicit targets bypass the implicit default. Reject unknown
profiles and explicit targets outside a named profile. Unqualified `down` stops the whole
project. `down --profile` stops that subset in reverse order. Switching profiles never
stops unrelated running services. An `up` without explicit targets or `--profile` also removes
owned containers of instances that are no longer declared or enabled, even when an implicit
`default` profile applies. Declared instances outside that profile keep running.

Expand required assets transitively, validate aliases and types, reject cycles, ambiguous
providers and disabled requirements. Prefer explicit `_requires`, then a unique enabled
provider, then a private managed instance when allowed. Track owners. Release private
dependencies after the last owner is removed. Never delete user-declared providers as a
side effect. Refuse stopping or uninstalling providers with remaining active consumers
(and uninstall with remaining declared consumers). Report the blocking consumer names.
`restart`, `reset` and recreation of an in-use provider are allowed: stop its active consumers
first in reverse dependency order. After readiness and any requested seed succeed, restart
only previously active consumers in dependency order. List them before acting. Retain their
data. If provider recovery fails, report blocked consumers and leave them stopped.

Validate references against the complete project first. For scoped env assembly, intersect
`include` with selected enabled instances, exclude private dependencies unless requested,
and omit overrides referring to excluded instances with a diagnostic on stderr. Never
reuse stale endpoints. Thus `minimal` in the example exports DB/cache without CRM or
payment URLs. Check collisions after filtering and prefixing, before explicit overrides.
Explicit targets never narrow env output: treat instances already running in the project as
selected too, so `lamctl up cache` keeps the variables of a running `db`. Use this union for
env rendering only. Reuse observed bindings without starting or recreating unrelated assets.
An explicit `--profile` still limits this union to its membership and required providers.

## 6. Offline and portable artifacts

`--offline`, `LAM_OFFLINE=1` or `settings.offline` forbids all external requests, including
reachability tests, background checks and recording. A complete cache takes the same
zero-request path even without a flag. Probe connectivity only on an actual cache miss
when online access is allowed. NetworkGate covers subprocesses, helper images, hooks and
URL dependencies. Replay must have no proxy fallback. Never resume recording implicitly.
Traffic a container starts by itself, such as upstream telemetry, is outside the gate; see
the introduction of 05-catalog for how catalog assets handle it.

`pull` prepares all enabled instances across profiles, transitive dependency, helper, Git/npm artifact,
manifest-relative file, generator and URL spec (including external references). Record
content digests and cache by identity. A bundle contains these inputs, platform inventory,
lock and image archives with checksums. User project files, seed content and sanitized mocks
travel in the matching checkout. Exclude credentials, runtime state and local approvals.
`pull` caches the locked built-in files too. Include them in the bundle. The receiving CLI must independently
recognize each release and verify its files. A newer installed catalog alone is no reason
to reject a bundle. Never import trust records from a bundle.
Validate paths, lock identity, platform and every digest before importing anything. Reject
mismatch without modifying the project. A fresh recipient supplies their own approvals.

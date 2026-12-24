# 03 — Project file (`lam.yaml`), lockfile (`lam.lock`), state (`.lam/state.json`)

## 1. `lam.yaml`

Committed. Human-edited and machine-edited (LAM must preserve comments, key order and
formatting when it edits — use the `yaml` Document API, never re-serialise from scratch).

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
  outputs:                         # files LAM writes on `lam up` / `lam env --write`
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
```

### Configuration and validation

Use explicit CLI options over environment overrides, then project settings, global settings
in `LAM_HOME/config.yaml` (default `~/.lam/config.yaml`), then defaults. Any offline
request wins. Global config includes registries, cache directory, accepted EULA IDs,
update-notifier preference and local generator approvals. Validate per-source paths,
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
The excerpt abbreviates digests and inline contents.

```yaml
lockVersion: 1
assets:
  db:
    ref: postgres@16
    source: builtin
    inputDigest: sha256:…
    files: [{ path: asset.lam.yaml, digest: 'sha256:…', contentBase64: '…' }]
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
- `lam install` with no args installs exactly what the lock says (`npm ci` semantics) if the
  lock matches lam.yaml; otherwise re-resolves only the mismatching instances.
- A `file` source whose content digest changed is re-locked automatically on `up` with a
  one-line notice (file assets are local; no surprise there).
- A `git`/`npm` source digest mismatch on fetch → `LAM_E_LOCK_MISMATCH` (supply-chain guard);
  `lam update <instance>` is the explicit way to accept new content.
- Every service and helper image has a tag and a `digests` map by target platform.
  Compose uses `ref@digest` for the selected platform. Never fall back to a mutable tag.
  Resolve supported platforms at lock time and verify the local image identity before use.
  Cache immutable image metadata alongside archives. Reject an unsupported platform explicitly.
- Lock entries include a canonical resolution-input hash (`inputDigest`), immutable source locator (Git commit
  or exact package version and integrity), manifest version and digest, and sorted relative
  paths and content hashes for generators, referenced files and cached URL specifications.
  Use `files[]` with `path`, `digest` and, for bundled bytes, `contentBase64`.
  Store the locked built-in manifest and its required source files as a deterministic inline
  snapshot in the committed lock, so a newer CLI can reconstruct older definitions without
  a prior cache. Verify before use. Executable snapshots require independent trust per spec 04.
  Never embed host credentials, machine paths or user data. File assets use committed sources.
- Fresh `up` with no lock resolves and writes it online or from complete verified cache.
  Compare inputs per instance, including transitive dependencies. Preserve unaffected pins
  byte-for-byte, even if upstream tags moved. Re-lock changed local content with a notice.
  Changed remote bytes for a locked identity fail until explicit `update`. A tag moving
  cannot silently replace a locked image. `update` stays within the declared range.
  Frozen installs and previews never repair a lock. Write atomically after verification.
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
## 5. Selection and dependencies

Resolve `enabled`, explicit targets and profiles in the planner before allocating resources.
`up`, `run`, `env`, `diff` and dry runs use the named profile or the declared `default`
when no targets are supplied. Explicit targets bypass the implicit default. Reject unknown
profiles and explicit targets outside a named profile. Unqualified `down` stops the whole
project. `down --profile` stops that subset in reverse order. Switching profiles never
stops unrelated running services. Only an unscoped full apply reconciles all orphans.

Expand required assets transitively, validate aliases and types, reject cycles, ambiguous
providers and disabled requirements. Prefer explicit `_requires`, then a unique enabled
provider, then a private managed instance when allowed. Track owners. Release private
dependencies after the last owner is removed. Never delete user-declared providers as a
side effect. Refuse stopping or uninstalling providers with remaining active consumers
(and uninstall with remaining declared consumers). Report the blocking consumer names.

Validate references against the complete project first. For scoped env assembly, intersect
`include` with selected enabled instances, exclude private dependencies unless requested,
and omit overrides referring to excluded instances with a diagnostic on stderr. Never
reuse stale endpoints. Thus `minimal` in the example exports DB/cache without CRM or
payment URLs. Check collisions after filtering and prefixing, before explicit overrides.

## 6. Offline and portable artifacts

`--offline`, `LAM_OFFLINE=1` or `settings.offline` forbids all external requests, including
reachability tests, background checks and recording. A complete cache takes the same
zero-request path even without a flag. Probe connectivity only on an actual cache miss
when online access is allowed. NetworkGate covers subprocesses, helper images, hooks and
URL dependencies. Replay must have no proxy fallback. Never resume recording implicitly.

`pull` prepares all enabled instances across profiles, transitive dependency, helper, Git/npm artifact,
manifest-relative file, generator and URL spec (including external references). Record
content digests and cache by identity. A bundle contains these inputs, platform inventory,
lock and image archives with checksums. User project files, seed content and sanitized mocks
travel in the matching checkout. Exclude credentials, runtime state and local approvals.
Validate paths, lock identity, platform and every digest before importing anything. Reject
mismatch without modifying the project. A fresh recipient supplies their own approvals.

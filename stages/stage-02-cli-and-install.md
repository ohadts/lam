# Stage 02 — CLI shell, resolver, planner, install

**Goal:** a usable CLI that manages lam.yaml/lam.lock and produces a full Plan, without starting any containers yet.
**Depends on:** 01. **Read first:** specs/01 §2–§3, §5–§8, specs/02, specs/03.

## Deliverables
1. CLI skeleton (commander):
   - global flags, a `Reporter` (human/json/quiet), the exit code mapping, and a top-level error handler that prints `code + message + hint`;
   - project discovery: walk up from cwd, plus `-C`.
2. `Resolver` with a `builtin` source (reads from `@lam/catalog`) and a `file` source. It computes manifest digests (canonical JSON → sha256). The `RegistrySource` interface is defined now; git/npm come in stage 10.
3. A placeholder catalog containing **`postgres` and `redis`** manifests only (the full catalog is stage 05). This is enough to exercise everything.
4. `Planner` (pure):
   - merges defaults and validates params;
   - resolves `@16` versionParam shorthand;
   - allocates ports against an injected `PortProbe` (with a Windows-excluded-ranges provider);
   - builds the internal/host views, interpolates, renders file templates into an in-memory file list, builds the dependency graph, applies the env collision check (case-insensitive), and computes the plan hash.
5. State store for `.lam/state.json`: atomic writes with EPERM/EBUSY retry, a project lock file with stale-pid detection, and backup on corruption.
6. Commands:
   - `init` (non-interactive): creates lam.yaml and `lam/`, updates `.gitignore` and `.gitattributes`;
   - `install`: with refs, `--as`, `--with`, `--port`; also no-args lock install; resolve image identities through the adapter. Stage 03 adds real image pulls and live install/uninstall;
   - `uninstall`, `list`, `info`, `search` (builtin only);
   - `version`;
   - hidden `lamctl plan --json` for debugging.

## Out of scope
Starting containers, env output, remote Git/npm sources, `requires` and managed dependencies
(stage 05), `pull` and bundles (stage 09).

## Additional deliverables

Complete a second pass for resolution and reproducibility before stage 03. Implement
specs/03 §§2–4 and the target, profile and `enabled` rules of §5, with injected registry,
image metadata and network adapters. Use fixture digests until stage 03 supplies the Docker
adapter. Inject the built-in release index (specs/04 §5) here. Stage 05 verifies generator
trust, stage 10 implements historical package retrieval and stage 12 ships the index.
Never fabricate production pins.
Wire `NetworkGate` now, including the offline precedence of §6 and a zero-call cache-hit path.
Implement selection first, then interpolation and collision checks. Model the resource
diff as pure data for stage 03. Apply template validation and secret propagation to plans.
Separate read-only inspection from state recovery and writes.

## Acceptance criteria
- **AC-02.1** `lamctl init` in an empty dir creates lam.yaml (`lamVersion: 1`, name = dir slug), `lam/`, and `.gitignore` entries `.lam/` and `.env.lam`. A second run fails with exit 7 unless `--force`.
- **AC-02.2** `lamctl install postgres@16 --as db --with user=app` adds the instance and writes lam.lock with a manifest digest. A comment placed in lam.yaml beforehand survives.
- **AC-02.3** `lamctl install postgres` twice without `--as` → the second run fails `LAM_E_INSTANCE_EXISTS` with hint `--as`.
- **AC-02.4** `lamctl install ./custom.lam.yaml` with a valid fixture works; an invalid one exits 3 listing all issues.
- **AC-02.5** Planner: two postgres instances with distinct env prefixes → distinct host ports, and the second gets a port in the configured range when 5432 is "taken" (fake PortProbe).
- **AC-02.6** Planner: two postgres instances without prefixes → `LAM_E_ENV_COLLISION`; with `env.prefix` set → ok.
- **AC-02.7** Allocated ports persist: planning twice with the same state yields the same ports.
- **AC-02.8** The plan hash is stable across runs and OSes (snapshot includes no absolute paths; path fields are normalised in the hash input).
- **AC-02.9** `lamctl list --json` and `lamctl info postgres --json` produce schema-valid JSON (schemas in testkit). Secrets are masked in `info`.
- **AC-02.10** Running a mutating command while another holds the project lock exits 7 `LAM_E_LOCKED`.
- **AC-02.11** All commands work from a subdirectory of the project, and with `-C`.
- **AC-02.12** Fake-e2e: the built binary runs init → install → list on Linux, macOS and Windows CI.
- **AC-02.13** Identical inputs give byte-identical sorted locks. Change one local manifest or referenced file and verify the notice and re-lock affect only changed inputs.
- **AC-02.14** Use injected current and historical release fixtures. A newer CLI resolves the exact locked built-in across minor and major catalog changes without rewriting the lock. Frozen install preserves the same pins. A project installed with the older CLI resolves from the cache after the upgrade with zero network calls. Reject changed content or unknown identities and give an upgrade hint for a newer lock. No file contents enter the lock.
- **AC-02.15** Resolve amd64 and arm64 pins from injected metadata. Reject unsupported targets and retain existing pins when a mutable tag changes.
- **AC-02.16** `install --frozen-lockfile` succeeds with an exact lock. Missing, incomplete or stale locks, local drift and editing flags fail before fetching, writing or applying.
- **AC-02.17** Test CLI, environment, project and global precedence, `LAM_HOME` isolation, offline overrides and zero network calls on cache hits.
- **AC-02.18** Default, named and explicit selection omit disabled instances and reject invalid targets. Detect collisions only among selected outputs. No disabled instance receives an allocation.
- **AC-02.19** Plan changes distinguish create, recreate, remove, unchanged, retained data and rename. Never include secrets in diff, plan JSON or diagnostics, even after URL interpolation or filters.
- **AC-02.20** A full default render catches unresolved template inputs. Exercise whitelisted helpers, escaped braces and manifest-relative directories. Preserve binary files.
- **AC-02.21** Corrupt and unsupported state is backed up once on mutation. Recover a stale lock and refuse a live lock. A read-only preview changes no bytes.
- **AC-02.22** Project identity: a moved project keeps its ID, a copied one gets a new ID and fresh state, and deleting `.lam/` at the same path gives the same ID.

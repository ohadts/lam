# Stage 03 — Runtime engine (docker compose driver)

**Goal:** `lamctl up` really starts healthy containers; the lifecycle commands work.
**Depends on:** 02. **Read first:** specs/01 §4–§6, §8, §10, specs/02 (lifecycle, safeguards), specs/03 §2, §4–§5, specs/04 §1 (mounts and probes), specs/06 §2, §6.

## Deliverables
1. The `Runtime` interface finalised in core; `FakeRuntime` in testkit.
2. `@lam/runtime-docker`:
   - `detect()`: docker binary discovery per OS (specs/06 §2), compose v2 check, engine running check, server arch, and Docker memory (for doctor). Errors use exit 4 with OS-specific hints ("Start Docker Desktop", "sudo systemctl start docker", "colima start").
   - Compose renderer: Plan → compose.yaml. Deterministic, with labels, a 127.0.0.1 port binding, named volumes, a per-project network, `pull_policy`, healthcheck mapping, and generated files written to `.lam/generated/<instance>/` and bind-mounted read-only.
   - `apply`, `stop`, `status`, `logs` (multiplexed stream, NDJSON in --json), `exec` (TTY passthrough), `copyTo`/`copyFrom`, and volume and image ops (`has`, `pull` with progress events).
3. Readiness waiter in core: runs manifest probes (exec / tcp / http / log / allOf) via the Runtime. It gives each service its own timeout, fails fast if a container exits, and on timeout reports the last 30 log lines.
4. Hook runner: `postStart` and `preStop` actions (exec, copyTo, http, wait).
5. Commands: `up` (with `[instance…]`, `--recreate`, `--wait-timeout`), `down` (`--volumes` with confirmation), `restart`, `status`, `logs`, `exec`, `shell`, `open`, `export compose`.
6. Idempotency: plan hash + healthy → `up` is a no-op. Changed inputs → recreate only affected services. Verify observed state and sidecars first.
7. Ctrl-C during `up`: cancel outstanding work, clear temporary files and locks, keep recovery records and already started containers, print how to clean up, exit 130.

## Additional deliverables

Start with a short spike on image references: on both Docker image stores, save, remove and
load an image in disposable engines, then run it through Compose with `pull_policy: never`.
Before building the driver, record the engine version, store, platform, original manifest
digest, image ID, tags and local resolution of `ref@digest` before and after load. Block
external traffic after export. Exercise the verified fallback even on a store that preserves
digests and document in an ADR which reference works (specs/03 §2). Also load an archive
saved on one store into the other, and record how to read the image config on each, because
the image ID means different things. Defer unavailable
store runs under AC-03.24. Do not change a developer's image store for this test.

Complete runtime reconciliation per specs/01 §10 and CLI safeguards in specs/02.
Connect the stage 02 resolver to real platform digests and explicit image pulls. Finish
live install/uninstall, `diff`, `up --dry-run`, `clean` and profile-scoped lifecycle.
Implement ownership inspection, service-level change detection, bounded recovery and
operation journaling before enabling the fast path. Support read-only project mounts.
Create and maintain `LAM_HOME/projects.json` here (specs/03 §4). Stage 09 reuses it for pruning.
Use test manifests for multiple services and dependencies. Stage 06 verifies purge with
real snapshots. Stage 09 extends the same preflight checks for doctor.

## Acceptance criteria
- **AC-03.1** The compose snapshot for the postgres+redis fixture is identical on Linux/macOS/Windows CI (path normalisation).
- **AC-03.2** By default all published ports bind to `127.0.0.1`. Explicit `0.0.0.0` warns on every `up`, including a no-op.
- **AC-03.3** Every resource carries `dev.lam.project` and `dev.lam.instance` labels.
- **AC-03.4** `@docker`: `lamctl up` brings postgres+redis to healthy and exits 0. `lamctl status --json` shows both `healthy`.
- **AC-03.5** `@docker`: a second `lamctl up` with no changes finishes in < 1 s on the reference Linux runner and recreates nothing (container IDs unchanged).
- **AC-03.6** `@docker`: changing a redis param recreates redis only (postgres ID unchanged).
- **AC-03.7** `@docker`: a manifest whose readiness never succeeds → exit 5, with the last log lines in the error.
- **AC-03.8** `@docker`: `lamctl down` removes containers and keeps the volume; data survives a following `up`. `lamctl down --volumes -y` removes it.
- **AC-03.9** `@docker`: `lamctl exec db -- psql -U lam -c "select 1"` returns 0 and prints `1`.
- **AC-03.10** `@docker`: two copies of the same project in different directories run simultaneously without conflicts.
- **AC-03.11** Fake: Docker not installed → exit 4 with an OS-specific hint (tested for all 3 platforms via an injected platform).
- **AC-03.12** `lamctl export compose -o x.yaml` → `docker compose -f x.yaml config` validates (`@docker`). The file contains no `.lam/` references. Export copies all required sidecars next to the output and rewrites paths.
- **AC-03.13** `@docker` Fresh `up` writes a missing lock, verifies local images and uses platform-specific `ref@digest` (or the verified local reference of specs/03 §2) plus `pull_policy: never`. Detect modified local assets during up.
- **AC-03.14** `@docker` Install Redis into running PostgreSQL. Only Redis starts. `--no-up` pulls without starting. Offline misses fail before editing. Uninstall removes containers and retains volumes unless purge is confirmed.
- **AC-03.15** Manual removal, disablement and rename produce accurate previews. Full apply removes only obsolete owned containers, retaining old volumes. `clean` preserves unknown, shared and foreign resources. Test cancellation and non-TTY refusal.
- **AC-03.16** `diff --json` and `up --dry-run` match the next apply, including affected volumes and ports. Missing artifacts, blocked ports and invalid config produce actionable diagnostics. Assert zero side effects.
- **AC-03.17** Verify dependency startup and reverse shutdown order, fresh log matching, combined probes and timing. Failed readiness blocks consumers. Failed preStop exits 8 with `LAM_E_HOOK_FAILED`, blocks the stop and preserves data; `down --force` then stops the service and keeps its volumes. A crashed container's preStop is skipped. Retry failed postStart without repeating completed hooks on healthy peers.
- **AC-03.18** `@docker` Recover after Docker restart, deleted containers, unhealthy services, missing generated files and stale state. Bound retries. Preserve unrelated IDs and data after partial startup.
- **AC-03.19** Ctrl-C mid-apply exits 130, releases the lock, retains a usable journal and names surviving resources. Rerun converges without duplicating successful work.
- **AC-03.20** Reuse a project's own pinned port, reject a foreign pin and replace a stolen automatic port with updated dependent endpoints.
- **AC-03.21** `@docker` Verify filtered multiplexed logs, since/tail, NDJSON follow, TTY exec, preferred shell and fallback, UI URL via injected opener, targeted restart and forced recreation.
- **AC-03.22** `@docker` Move exported Compose and sidecars to an empty directory without lamctl or original paths. Start the stack, query a configured service and tear down.
- **AC-03.23** Profile switching preserves healthy excluded services. Explicitly scoped up skips orphan cleanup. Scoped down only removes selected containers. A changed config in a multi-service asset preserves its unchanged sibling's ID.
- **AC-03.24** `@docker` An image that was saved, removed and loaded again starts under `up --offline` on both the older and the containerd image store, including an archive saved on the other store. An image whose content does not match the lock is rejected.
- **AC-03.25** `@docker` On Linux, `.lam/` is owner-only and a container running as a non-root user can still read its generated files.
- **AC-03.26** `@docker` After the project directory is moved, `up` keeps volumes and data and leaves no duplicate containers. After deleting local state at the new path, recover the same ID and data. `clean` lists abandoned containers but never those of the moved project. A fresh clone at the vacated path must not adopt the moved volumes.
- **AC-03.27** With a `default` profile, a plain `up` removes containers of undeclared or disabled instances and leaves declared instances outside the profile running.
- **AC-03.28** Hook failures exit 8 with `LAM_E_HOOK_FAILED`, naming the instance and step.
- **AC-03.29** Two projects that apply at the same time both end up in `projects.json`. An interrupted write leaves the previous file valid, and a corrupt file is backed up and rebuilt.

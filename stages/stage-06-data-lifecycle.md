# Stage 06 — Data lifecycle: seed, reset, snapshot, restore

**Goal:** get to a known data state in seconds, and back again.
**Depends on:** 05. **Read first:** specs/04 (`data` block, §7), specs/02 (Data commands), specs/03 §§4–5 (state and shared providers), specs/01 §10, specs/06 §6.

## Deliverables
1. Seed engine:
   - resolves the instance `seed:` block against manifest `data.seed.accepts`;
   - normalises CRLF→LF for text seed files;
   - runs the actions;
   - records `seededAt` and `seedHash` (a hash of the seed content associated with the volume identities) in state.
   - First eligible `up` auto-seeds each new volume set. `--no-seed` leaves it pending. If the seed content hash changed, `up` prints a notice suggesting `lamctl reset <inst>` (it does not auto-reset).
2. `lamctl seed [inst…] [--force | --mark-seeded]`.
3. `lamctl reset [inst…]`: stop the instance → remove its volumes → up → seed. Confirmation required, showing exactly which volumes will be deleted.
4. Snapshots:
   - strategy `exec` (logical dump, from the manifest) or `volume` (default: tar of each named volume via a helper container `busybox`/`alpine` with an image pinned in core);
   - stored as `.lam/snapshots/<inst>/<name>.tar.gz` plus `index.json` (name, created, size, strategy, manifest and engine versions, lamctl version, seed state, volume set and per-entry hashes);
   - restore refuses a snapshot from a different major manifest version unless `--force`.
5. `lamctl snapshot`, `lamctl restore` (confirm replacement unless `-y`), `lamctl snapshots`, all supporting `--all`.
6. A `restore` mid-way failure leaves the instance stopped with a clear message (never a half-restored running DB).

## Additional deliverables

Complete conformance steps 5 and 6 now for all applicable core assets. Use a reduced
example with the real SQL seed directory until stage 08. Implement specs/04 §7, including
`--no-seed`, interrupted-operation recovery, volume identity checks and the purge path.
Preserve the original volumes until the restored set passes validation.
The PostgreSQL dump and restore commands in specs/04 §1 have not been run yet. Check them
against real containers first and correct the spec if needed.

## Acceptance criteria
- **AC-06.1** `@docker`: reduced example first `up` seeds postgres from `lam/db/init/*.sql`; a second `up` doesn't re-seed (row count unchanged).
- **AC-06.2** `@docker`: `lamctl reset db -y` → data back to the seed state.
- **AC-06.3** `@docker`: for postgres (exec strategy) and redis (volume strategy): snapshot → mutate → confirmed restore → original data. The postgres case covers two databases, an extra role, a table created after the snapshot and a database named `postgres`.
- **AC-06.4** `lamctl snapshots --json` lists entries with size and timestamp.
- **AC-06.5** Seed files with CRLF line endings run correctly (fixture committed with CRLF via `.gitattributes` `-text`).
- **AC-06.6** Changing a seed file and running `up` prints the "seed changed" notice and does not modify data.
- **AC-06.7** `lamctl reset` without `-y` in a non-TTY exits 2 with a hint (it never silently deletes data).
- **AC-06.8** Restoring a snapshot taken with manifest major N on major N+1 fails with `LAM_E_SNAPSHOT_INCOMPATIBLE`.
- **AC-06.9** `@docker` All nine core assets pass conformance steps 1–7 with explicit reasons for inapplicable checks. Seed fixtures and snapshot/restore assertions must run for supported strategies.
- **AC-06.10** `--no-seed` leaves the seed pending until the next eligible `up`. Replacing a volume invalidates stale completion. A failed second seed script blocks blind retries and offers explicit recovery.
- **AC-06.11** Interrupt reset after each destructive boundary. Verify accurate recovery diagnostics, no false successful state and no unconfirmed additional deletion.
- **AC-06.12** `@docker` Capture a consistent snapshot during writes. Verify multi-volume consistency, named `--all` set, partial-failure reporting and atomic publication.
- **AC-06.13** Reject corrupt, truncated or incomplete snapshots before altering live data even with `--force`. Simulate mid-restore failure and prove the instance stops, original data remains recoverable and seed state is accurate on recovery.
- **AC-06.14** An incompatible PostgreSQL major upgrade exits 7 with `LAM_E_VOLUME_INCOMPATIBLE` before attaching old volumes. Verify migration guidance, preservation and explicit reset. Test manifest-major override separately.
- **AC-06.15** Uninstall preserves snapshots and volumes. `--purge` previews exact targets, respects refusal and removes only the intended resources after consent.
- **AC-06.16** `@docker` Delete `.lam/` while seeded volumes exist: `up` starts normally, does not seed and warns. `seed --mark-seeded` clears the warning and records the volume identities and seed hash without changing data. Reject conflicting flags and missing volumes.
- **AC-06.17** `@docker` Inject an SQL error before a valid trailing statement. `psql` exits nonzero, staging stays offline and original volumes remain recoverable. Repeat with a quoted bootstrap role and verify a failed dump never publishes a snapshot. A failed seed exits 8 with `LAM_E_SEED_FAILED`, and the next `up` exits 8 with `LAM_E_SEED_INCOMPLETE`.
- **AC-06.18** `reset` of an in-use provider names its consumers in the confirmation, restarts only previously active consumers and keeps their data. A failed provider seed leaves consumers stopped with recovery instructions.

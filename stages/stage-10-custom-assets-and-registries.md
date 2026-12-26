# Stage 10 — Custom assets and team registries

**Goal:** a tech lead publishes the team's internal assets once (e.g. `customer-profile` mock, `legacy-crm` stub), and every repo installs them by name.
**Depends on:** 09. **Read first:** specs/00 (product acceptance), specs/03 §§2–3 and §6, specs/04 §§5–6, specs/05 §4, specs/06 §§5–6, ADR-012.

## Deliverables
1. Authoring commands:
   - `lamctl asset new <name> [--from <asset>]` scaffolds a manifest with the `$schema` comment, a README and a test stub;
   - `lamctl asset validate <file>` runs schema + semantic checks and prints the resolved plan for the defaults;
   - `lamctl asset test <file>` runs the conformance steps against a temp project.
2. A **git registry** source:
   - the repo layout is `assets/<name>/asset.lam.yaml` (+ README, generator) and an optional `registry.yaml` (name, description, maintainers);
   - cloned/fetched into `~/.lam/registries/<name>`;
   - versions come from git tags `<name>@<semver>` or, if there are none, from manifest `metadata.version` on the default branch;
   - `lamctl registry sync` fetches; `install` uses a cached clone when offline.
3. An **npm registry** source: packages named `lam-asset-<name>` or `@scope/lam-asset-<name>`, with `lam` metadata in package.json pointing at the manifest. Uses the user's npm config/auth by shelling out to `npm pack`/`npm view` (respects corporate registries and `.npmrc`).
4. `lamctl registry add|remove|list|sync`, at global and project level (`registries:` in lam.yaml).
5. Lock digest verification for git/npm (`LAM_E_LOCK_MISMATCH`); `lamctl update` to accept changes, showing a manifest diff.
6. A template repo under `templates/registry/` with a GitHub Actions workflow that runs `lamctl asset validate` and `lamctl asset test` for every asset on PR. This is what a team copies.
7. `lamctl search` spans builtin + all registries, marking the source.

## Additional deliverables

Use the injected adapter in specs/06 §6 for Git/npm. Complete direct Git subpath/ref
support, immutable remote lock checks, cache and portable bundle support for both sources.
Run stage 09 again with both sources. Validate every catalog asset through the public CLI.
Build the runnable orders service in specs/05 §4 and exercise the product acceptance flow
below. The release stage repeats it from a clean packaged installation.

### Product acceptance flow

1. Start from a clean checkout with a fresh home, explicitly accepted licenses and a
   provisioned JDK. Cache Maven wrapper, plugins and dependencies separately. Use native
   wrapper commands on Windows. Time the first `lamctl up` and clone-to-green test separately.
2. Run `lamctl run -- ./mvnw test`. Inspect the order, cached value, two mock interactions,
   delivered message and stored invoice. Check the actual Spring profile and endpoints.
3. Run `lamctl snapshot --all baseline`, mutate, `lamctl reset -y` and verify seed state.
   Run `lamctl restore --all baseline -y` and assert restored persistent data. Report skipped
   stateless assets. Confirm no accidental reseeding.
4. Run `lamctl pull` once, create `lamctl bundle` for the clean recipient and run `lamctl down`. Apply the stage 09 egress controls. Run
   `lamctl up --offline`, `lamctl run -- ./mvnw -o test` and `lamctl down`. Verify effects
   again with new correlation IDs, identical locked inputs and no external requests from lamctl or Docker.
5. Repeat offline on a second clean checkout after `lamctl bundle load <file>` with the matching committed lock, sanitized mocks, prepared
   build cache and independent approvals. Retain timing, version and network evidence.

## Acceptance criteria
- **AC-10.1** `lamctl asset new foo` creates a manifest that `lamctl asset validate` accepts.
- **AC-10.2** Git registry: a local bare repo fixture with two tagged versions → `lamctl install team/foo@^1` locks the 1.x version, and `lamctl update` stays within `^1`. Explicitly editing the range to `^2` before update shows the major-version diff.
- **AC-10.3** Git registry content changed upstream for the same tag (force-pushed) → `LAM_E_LOCK_MISMATCH` on a fresh clone.
- **AC-10.4** npm registry: install from a local `verdaccio` (`@docker`) or a packed tarball fixture (no Docker) via `npm:` ref.
- **AC-10.5** Offline: after one `lamctl install`, deleting network access → `lamctl install` (lock install) in a fresh clone of the project works from the cache.
- **AC-10.6** The same name in two registries → `LAM_E_AMBIGUOUS_ASSET` listing both qualified names.
- **AC-10.7** The registry template's CI workflow passes `actionlint`, and its sample asset passes `lamctl asset validate`.
- **AC-10.8** `examples/lam/assets/legacy-crm.lam.yaml` passes `lamctl asset test` (`@docker`).
- **AC-10.9** Install a direct Git URL with subpath and pinned ref and a scoped npm package. Exercise project/global precedence, builtin priority, ambiguity diagnostics and qualification.
- **AC-10.10** Tamper separately with a remote generator, referenced file or package while leaving manifest text unchanged. Verify lock mismatch, explicit reviewed update and renewed consent where required.
- **AC-10.11** `@docker` Rerun AC-09.2 and AC-09.8 with Git, npm, generators, source directories and URL references. Remove registry access and original caches. Frozen install and local startup work from imported artifacts. Sync cannot fetch offline.
- **AC-10.12** Validate all catalog manifests via the public command. Prove an untrusted generator and npm lifecycle scripts never run during inspection or fetch. An npm-sourced generator needs `--allow-generators`, like a Git one.
- **AC-10.13** `@docker` `@jdk` `@maven` Complete steps 1–3 of the product acceptance flow with no manual config edits. Verify the unmatched mock path and restored rows separately.
- **AC-10.14** `@docker` `@jdk` `@maven` Complete steps 4–5 disconnected. Preserve test evidence for all six dependencies and prove the lock and committed project configuration are unchanged.
- **AC-10.15** A newer CLI retrieves an older built-in from an indexed release package fixture without running package scripts. Prepare once, then use the cached generator offline without requests, lock edits or approval prompts. An empty offline cache exits 6.
- **AC-10.16** `lamctl update` on a built-in with a newer major lists removed or changed parameters and outputs and asks first. Invalid parameters or a refusal leave lam.yaml and the lock unchanged. An `@manifest:` pin is not crossed.

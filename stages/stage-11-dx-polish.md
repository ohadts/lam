# Stage 11 — Developer-experience polish

**Goal:** it feels like a product. Onboarding is delightful, failures are self-explanatory, and the docs are complete.
**Depends on:** 10. **Read first:** specs/00 (personas, goal 1), specs/02, specs/06 §7.

## Deliverables
1. Interactive `lamctl init`:
   - detects the project type (pom.xml/build.gradle → Spring; package.json; *.csproj);
   - scans existing config for hints: `application*.yml` mentioning `jdbc:postgresql`, `spring.cloud.azure.servicebus`, `spring.data.redis`, and `docker-compose.yml` services;
   - proposes assets with checkboxes (@clack/prompts) and writes lam.yaml + env outputs in the right format (Spring → `spring-yaml` at `src/main/resources/application-lam.yml`).
2. `lamctl import compose <file>`: best-effort conversion of an existing docker-compose.yml into lam.yaml instances, mapping known images to catalog assets and creating file assets for the rest.
3. `lamctl status --watch`: a live TUI table (health, ports, CPU/mem from `docker stats`), with keys `l` (logs), `r` (restart), `q` (quit). Degrades to periodic plain output on dumb terminals.
4. Profiles: document and retest selection on up/down/env/run, diff and dry-run, including implicit defaults and managed dependencies.
5. Shell completions for bash/zsh/fish/PowerShell, including dynamic instance-name completion.
6. Friendlier failures. A "what happened / why / fix" layout for the top 15 error codes. "Did you mean" suggestions for commands, instances and assets.
7. A docs site: the generated references plus guides, built with a static generator (VitePress, ADR), deployable to GitHub Pages via workflow.

## Additional deliverables

Expose and document existing planner selection. Cover CLI and config references,
progress and masking rules, shell-specific walkthroughs, offline preparation, approvals,
failure recovery, volume compatibility, migrations and troubleshooting.

## Acceptance criteria
- **AC-11.1** `lamctl init --interactive` on a fixture Spring project whose `application.yml` references Postgres, Redis and Service Bus pre-selects those three (prompt driver test).
- **AC-11.2** `lamctl import compose` on a fixture with postgres, redis and a custom image produces 2 catalog instances + 1 file asset that passes validate.
- **AC-11.3** `lamctl up --profile minimal` starts only the profile's instances.
- **AC-11.4** Completion scripts are generated for all 4 shells. The bash script completes instance names from lam.yaml (test via `compgen` in Linux CI).
- **AC-11.5** `lamctl stauts` → "did you mean `status`?" with exit 2.
- **AC-11.6** No command makes background or update-check requests (tests with a recording `NetworkGate`).
- **AC-11.7** The docs build succeeds. The docs-coverage test passes (every command, error code and catalog asset has a page).
- **AC-11.8** Time-to-first-up measured on `examples/` with images cached: < 60 s on the Linux CI runner (`@docker`; report the number in PROGRESS.md).
- **AC-11.9** Drive `status --watch` with fake keys and a fake clock. Verify logs, targeted restart, quit, CPU/memory, non-TTY output and lock cleanup.
- **AC-11.10** Check implicit default and explicit profiles across commands. Changing profiles preserves unrelated services and regenerates only selected outputs.
- **AC-11.11** With the network available, an ordinary cached `up` issues zero requests from lamctl. `search` and `registry sync` contact only the configured registries, through `NetworkGate`.
- **AC-11.12** Verify generated CLI reference in both directions, every schema and asset page, Windows/POSIX instructions and all new command examples. Confirm scaffolded schema URLs use the selected scope.
- **AC-11.13** Golden tests cover quiet, JSON, streaming NDJSON, non-TTY color suppression, hints, exit mapping, debug rotation and end-to-end masking.

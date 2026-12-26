# Stage 05 — Core catalog

**Goal:** the nine core assets passing all pre-data conformance checks.
**Depends on:** 04. **Read first:** specs/05 §1 (core table), §2, §3; specs/03 §5; specs/04.

## Deliverables
1. The conformance harness in testkit (specs/05 §3), parameterised per asset.
2. Assets, in this order (each one finished, with its README and conformance test, before the next):
   `postgres` (upgrade the stage 02 placeholder), `redis` (upgrade), `mysql`, `mongo`, `rabbitmq`, `kafka`, `mailpit`, `minio`, `keycloak`.
3. `requires` / managed dependency support in planner (specs/04 §4). No core asset strictly needs it, but rabbitmq's definitions generator and the stage 08 Azure assets will. Build it here and test it with a fixture.
4. The generator runtime (specs/04 §5) with vm context, timeout and trust rules; rabbitmq `definitions.json` is its first real use.
5. `lamctl search` shows tags and descriptions; `lamctl info <asset>` renders params and outputs as tables.
6. Image tag verification script `pnpm catalog:check-images`: for each asset, checks that the pinned tag exists for amd64 and arm64 (`docker manifest inspect`) and prints a report. It runs in the integration CI job.

## Additional deliverables

Build the conformance harness and generator/dependency support before completing the
nine assets. Run the shared validator directly here. Stage 06 owns the data-dependent
steps for all nine assets and stage 10 repeats validation via the public command.
Implement ownership and trust rules per specs/03 §5 and 04 §§4–5. Define storage
compatibility for each persistent asset. Verify exact Spring properties per asset.
Turn off upstream telemetry and update checks where possible (specs/05).

## Acceptance criteria
- **AC-05.1** Each of the 9 assets passes conformance steps 1–2 (no Docker).
- **AC-05.2** `@docker`: each of the 9 assets passes steps 3, 4 and 7. Steps 5 and 6 must pass in AC-06.9.
- **AC-05.3** Kafka: produce/consume works from the host (kafkajs to the host bootstrap) **and** from another container (a test helper container using the internal bootstrap).
- **AC-05.4** RabbitMQ: queues/exchanges/bindings from params exist after `up` (verified via the management API).
- **AC-05.5** Generator trust: a `file`-sourced manifest with a generator fails with `LAM_E_GENERATOR_UNTRUSTED` unless `--allow-generators`. The lock records the digest and local config records consent. A second run by that user needs no prompt.
- **AC-05.6** A generator that loops forever is killed at the timeout with `LAM_E_GENERATOR_TIMEOUT`.
- **AC-05.7** Every catalog README has the sections: Parameters, Outputs, Env vars (dotenv + Spring), Seed, Snapshot, Gotchas, Upstream licence (lint test).
- **AC-05.8** `pnpm catalog:check-images` reports all core images as multi-arch, or lists exceptions that match each asset's `spec.platforms`.
- **AC-05.9** Explicit `_requires` reuses a provider. Two consumers share it without duplicate creation. Removing either consumer preserves it. Reject disabled, ambiguous, missing, incompatible and cyclic requirements.
- **AC-05.10** A scoped consumer starts its transitive prerequisites. Refuse stopping or uninstalling a provider in use. Remove private managed services only after their last owner disappears.
- **AC-05.11** Change generator bytes without editing YAML, then change an adjacent source file. Both invalidate approval. A fresh home, copied lock or `--yes` alone grants no trust.
- **AC-05.12** Reject generator output escaping the instance directory. Validate returned env keys. A lock entry edited to say `builtin` never makes foreign generator code run.
- **AC-05.13** Each asset declares supported engine/storage compatibility, has pinned image metadata and verifies Spring property names against a recorded version.
- **AC-05.14** `restart` and recreation of an in-use provider stop its consumers first, start them again afterwards, name them up front and keep their data. Re-locking a provider re-plans its dependents only.
- **AC-05.15** `requires.<alias>.outputs.*` gives a consumer the provider's internal-view outputs. A secret output stays masked in plans and logs.
- **AC-05.16** Each README lists telemetry or update checks that cannot be turned off, or states that there are none (lint test).
- **AC-05.17** Test historical RabbitMQ generator fixtures with an empty approval store (AC-08.14 covers the Azure generators). A verified built-in runs without prompting. Substituting the manifest, generator or adjacent file, even with matching edits to the lock, blocks execution. Verify identical third-party code still requires approval.

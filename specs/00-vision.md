# 00 — Vision

## Problem

A typical backend service depends on a handful of things that are not the service itself:
a relational DB, a cache, a message broker, one or two cloud services (often Azure or AWS),
and several third-party HTTP APIs (payments, identity, internal platform services).

Today each developer wires these up by hand: a half-maintained `docker-compose.yml`, a wiki
page of connection strings, shared cloud "dev" resources that break when someone else is
using them, and no way at all to work on a plane. Third-party APIs are the worst: either
you hit a shared sandbox (online only, flaky, rate-limited) or you hand-write mocks that
drift from reality.

## Product statement

lamctl is a CLI, installed via npm, that treats a project's infrastructure dependencies the
way npm treats code dependencies:

- **Declared** in a committed file (`lam.yaml`), pinned in a lockfile (`lam.lock`).
- **Installed** by name from a catalog (`lamctl install postgres`) or from a spec file
  (`lamctl install ./assets/foo.lam.yaml`).
- **Run** locally as containers with one command (`lamctl up`), health-checked and ready.
- **Wired** into the app automatically (`lamctl run -- <cmd>` / `lamctl env`), producing
  connection strings in the formats the app already uses (dotenv, Spring properties, JSON).
- **Stateful on purpose**: seed, reset, snapshot and restore data, so a developer can get
  back to a known state in seconds.
- **Offline-first**: after one online `lamctl pull`, local workflows need no external network.
  Third-party APIs can be **recorded** once online and **replayed** forever offline.

## Goals (v1)

1. Zero-to-running for a new team member: `git clone && lamctl up` in under 5 minutes
   (excluding image download time).
2. Every catalog asset reaches "healthy" and exposes typed connection outputs.
3. In a prepared `lamctl up`, lamctl and Docker make zero external requests, even without `--offline`.
   Catalog containers work with outbound traffic blocked. Upstream telemetry that cannot be
   turned off is documented per asset. Local probes and inter-service traffic remain available.
4. Record/replay for HTTP APIs good enough to replace a shared sandbox for daily work.
5. First-class Azure: Service Bus, Event Hubs, Storage (Azurite), Cosmos DB.
6. Custom assets definable in a single YAML file without writing code.
7. Works natively on macOS (Intel + Apple Silicon), Linux and Windows (PowerShell/cmd, plus WSL2) from day one, with Docker
   Desktop, Docker Engine, OrbStack, Rancher Desktop or Colima.

## Non-goals (v1)

- Not a production deployment tool. No Kubernetes manifests, no Terraform.
- Not a replacement for docker compose in general — lamctl generates compose; power users can
  `lamctl export compose` and leave.
- Not running the developer's own application in a container (it runs on the host via
  `lamctl run`). This may come later.
- No GUI. A TUI status view is in scope (stage 11).
- No Podman support guarantee in v1 (keep the `Runtime` interface open for it).
- No hosted/public registry service. Registries are git repos or npm packages.

## Personas

- **Ohad, backend dev (primary).** Spring Boot microservices on AKS, Azure Service Bus,
  Postgres, Redis, several internal REST APIs. Wants to code on a train and run
  integration tests locally without the shared dev environment.
- **Frontend dev.** Needs the backend's dependencies only to run the backend locally;
  wants `lamctl up` and nothing else to learn.
- **Platform/tech lead.** Wants a team-wide catalog of internal assets (e.g. a mock of the
  internal "customer-profile" service) published once and reused by every repo.

## Success metrics

- Time from clone to green local integration test suite.
- Number of hand-written compose files deleted from team repos.
- % of daily dev sessions that need no cloud resources.

## Naming

- Product: **lamctl**. Binary: `lamctl`. npm package: `lamctl`. Files, variables
  and labels keep the short prefix `lam`: `lam.yaml`, `.lam/`, `LAM_*`, `dev.lam.*`.

> NOTE (ADR-184): the product was called LAM, with the command `lam` and the package `@lam/cli`.
- An **asset type** is a reusable definition (e.g. `postgres`). An **asset instance** is a
  named use of it in a project (e.g. `orders-db` using `postgres@16`).

## v1 product acceptance

The release test uses a real host-side Spring Boot orders service in `examples/`. A fresh
checkout with the CLI, Docker, JDK and required license acceptance available must reach
healthy in under five minutes excluding image downloads. Measure clone-to-green separately,
including application build time. No manual connection edits or pre-existing `.lam/` state.

Exercise the full workflow in [stage 10](../stages/stage-10-custom-assets-and-registries.md)
and repeat against the packed CLI in [stage 12](../stages/stage-12-release.md).
One request must exercise the seeded database, cache, recorded payments API, team CRM stub,
message broker and blob store. Verify the effects, reset and restore, then repeat disconnected.

`lamctl pull` prepares lamctl dependencies. The application owner prepares its own build tools
and dependencies, including Maven wrapper, plugins and JDK. Recording a new upstream response,
synchronizing remote registries and fetching updates inherently require connectivity.
User-supplied applications and arbitrary images are outside lamctl's network enforcement boundary.

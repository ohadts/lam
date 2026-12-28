# lamctl — Local Assets Manager

> `npm` for your project's infrastructure dependencies. Declare the databases, caches,
> brokers, cloud emulators and third-party APIs your service needs; lamctl installs, runs,
> seeds, snapshots and wires them up locally so you can develop **completely offline**.

```bash
lamctl init
lamctl install postgres redis azure-service-bus
lamctl install http-mock --as payments-api
lamctl install ./lam/assets/legacy-soap.lam.yaml
lamctl up
lamctl run -- mvn spring-boot:run      # app starts with all connection env vars injected
```

Version 1.0.0 is complete but **not published yet**: smoke runs by a person on Linux, macOS and Windows are still
missing, see the [release checklist](docs/release-checklist.md). Until then, build it from this repository. You need
Node.js 20.19 or later, pnpm, and Docker with Compose 2.

```bash
pnpm install
pnpm release:package release
npm install --global ./release/lamctl-1.0.0.tgz
```

## Read on

| Page | About |
|---|---|
| [Getting started](docs/getting-started.md) | From nothing to a running project |
| [Example](examples/README.md) | A Spring Boot service with six dependencies, in five minutes |
| [Documentation](docs/README.md) | Guides, commands, file formats, error codes |
| [Where lamctl runs](docs/support-matrix.md) | What has been verified, and what has not |
| [Roadmap](docs/roadmap.md) | What may come later |
| [Contributing](CONTRIBUTING.md) | How to build and test |

## Built-in assets

[Databases, caches, brokers, mocks and Azure emulators](docs/assets/index.md): PostgreSQL, MySQL, MongoDB, Redis,
RabbitMQ, Kafka, MinIO, Mailpit, Keycloak, HTTP and OpenAPI mocks, Azurite, Azure Service Bus, Azure Event Hubs and
Azure Cosmos DB.

## Layout

| Path | Purpose |
|---|---|
| `packages/` | `core` (model and planning), `runtime-docker`, `catalog` (built-in assets), `cli`, `testkit` |
| `docs/` | User documentation, also built as a site |
| `examples/` | A realistic project with its own asset and recorded API |
| `templates/` | Starting point for a registry of your own |
| `scripts/release/` | Packing, and the gate that decides about a release |
| `specs/`, `stages/` | What was to be built, in which order, with acceptance criteria |
| `PROGRESS.md`, `DECISIONS.md` | What is done and why it was done this way |

## Stage map

| # | Stage | Outcome |
|---|---|---|
| 00 | Bootstrap | Monorepo, tooling, CI, `pnpm verify` |
| 01 | Schemas & model | zod schemas for lam.yaml / manifest / lock, interpolation engine |
| 02 | CLI shell & install | `init`, `install`, `uninstall`, `list`, `info` — no containers yet |
| 03 | Runtime engine | `up`, `down`, `status`, `logs`, `exec` via docker compose |
| 04 | Connections & env | `env`, `run --`, dotenv / Spring / JSON outputs |
| 05 | Core catalog | postgres, mysql, mongo, redis, rabbitmq, kafka, mailpit, minio, keycloak |
| 06 | Data lifecycle | `seed`, `reset`, `snapshot`, `restore` |
| 07 | HTTP API mocks | `http-mock` (WireMock), `openapi-mock` (Prism), record → replay |
| 08 | Azure assets | Service Bus, Event Hubs, Azurite, Cosmos DB emulators |
| 09 | Offline mode | `pull`, `cache`, `bundle`, `doctor --offline`, network-free `up` |
| 10 | Custom assets & registries | spec-file install, git/npm registries, `lamctl asset new/validate` |
| 11 | DX polish | interactive `init`, TUI status, completions, profiles, docs site |
| 12 | Release | e2e matrix, packaging, npm publish workflow, v1.0.0 |

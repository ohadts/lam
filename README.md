# lamctl — Local Assets Manager

[![npm](https://img.shields.io/npm/v/lamctl)](https://www.npmjs.com/package/lamctl)
[![CI](https://github.com/ohadts/lam/actions/workflows/ci.yml/badge.svg)](https://github.com/ohadts/lam/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**`npm` for the infrastructure your project depends on.** Name the databases, caches, brokers, cloud
emulators and third-party APIs your service needs. lamctl runs them on your computer, hands your
application the addresses, and keeps working with the network unplugged.

![Six healthy services on one computer, with the network cable unplugged](docs/public/lamctl-offline.svg)

[Website](https://ohadts.github.io/lam/) ·
[Getting started](docs/getting-started.md) ·
[Documentation](docs/README.md) ·
[Example project](examples/README.md)

## Quick start

You need [Node.js](https://nodejs.org) 20.19 or later, and Docker with its Compose and buildx plugins.
Docker Desktop has both.

```bash
npm install --global lamctl

lamctl init
lamctl install postgres redis
lamctl up
lamctl run -- npm start
```

`lamctl up` waits until every service can really be used. `lamctl run` starts your application with
`DATABASE_URL`, `REDIS_URL` and the rest in its environment. Commit `lam.yaml` and `lam.lock`, and
everybody after you only needs `lamctl up`.

Already have a Compose file? Bring it along, after a preview of what becomes of every service:

```bash
lamctl import compose docker-compose.yml
```

## What you get

| | |
|---|---|
| **One file for the whole stack** | `lam.yaml` says what the project needs. `lam.lock` pins every image by digest, so everybody runs the same thing. |
| **Connections without copying** | Variables for any program, plus files for dotenv, Spring Boot and .NET. If a port is taken, lamctl picks another and your application gets that one. |
| **Data you can break** | `seed`, `snapshot`, `restore` and `reset`: try a migration, then go back. |
| **Third-party APIs, recorded** | Record the real API once and replay it offline. Fields that look like secrets are redacted before anything is saved. Or mock straight from an OpenAPI description. |
| **Azure without a subscription** | Emulators for Service Bus, Event Hubs, Storage and Cosmos DB, with your queues, topics and containers already created. |
| **Really offline** | After one `lamctl pull`, everything works without a network. `lamctl bundle` carries a project to a computer that has none. |
| **Your own assets** | Describe an internal service in one YAML file. Share it with your team through Git or npm. |
| **No lock-in, no telemetry** | `lamctl export compose` writes a Compose file that works without lamctl. Nothing about your project is sent anywhere. |

## A real project

A service with a database, a cache, a message bus and a payment provider is this much `lam.yaml`:

```yaml
lamVersion: 1
name: orders-service

assets:
  db:
    use: postgres@16
    seed: { sql: ./lam/db/init }
  cache:
    use: redis@7
  bus:
    use: azure-service-bus
    with: { queues: [orders.created, orders.cancelled] }
  payments-api:
    use: http-mock
    with: { recordTarget: https://sandbox.payments.example.com }

env:
  outputs:
    - { format: spring-yaml, path: src/main/resources/application-lam.yml }
```

In the [recorded smoke run](docs/smoke-results/1.0.0-macos.txt) on an Apple M4, PostgreSQL, Redis, Service Bus and
an HTTP mock were all healthy about 13 seconds after `lamctl up`, with the images already downloaded.

## Built-in assets

| Kind | Assets |
|---|---|
| Databases and caches | [PostgreSQL](docs/assets/postgres.md), [MySQL](docs/assets/mysql.md), [MongoDB](docs/assets/mongo.md), [Redis](docs/assets/redis.md) |
| Messaging | [Kafka](docs/assets/kafka.md), [RabbitMQ](docs/assets/rabbitmq.md) |
| Azure | [Service Bus](docs/assets/azure-service-bus.md), [Event Hubs](docs/assets/azure-event-hubs.md), [Storage](docs/assets/azurite.md), [Cosmos DB](docs/assets/azure-cosmos.md) |
| APIs of others | [HTTP mock](docs/assets/http-mock.md) (record and replay), [OpenAPI mock](docs/assets/openapi-mock.md) |
| Files, mail and login | [MinIO](docs/assets/minio.md) (S3 API), [Mailpit](docs/assets/mailpit.md), [Keycloak](docs/assets/keycloak.md) |

Something missing? [Write an asset](docs/custom-assets.md), or see the [roadmap](docs/roadmap.md).

## Compared with setting it up yourself

| You need to | By hand | With lamctl |
|---|---|---|
| Start the services | Write a Compose file, health checks and init scripts, and maintain them | `lamctl install`, then `lamctl up` |
| Connect the application | Copy connection strings from a wiki page into `.env` | `lamctl run -- <command>` |
| Keep a team on the same versions | Hope that nobody's image tag has moved | Digests in `lam.lock` |
| Call a third-party API | Share a sandbox, or write mocks that drift | `lamctl mock record`, then `lamctl mock replay` |
| Get back to known data | Delete the volume and run the scripts again | `lamctl restore` or `lamctl reset` |
| Use Azure Service Bus locally | Assemble the emulator, its SQL Server and its configuration | `lamctl install azure-service-bus` |
| Work on a offline | Find out what was not downloaded | `lamctl pull` before you unplug |

### What it saves

A new project can be built and tested before anyone opens a cloud account for it, and a team does not
need a cloud environment for each developer. The website has a
[calculator](https://ohadts.github.io/lam/#cost) that uses Azure's list prices and your own numbers. lamctl is free and
open source. Docker Desktop needs a paid subscription in larger companies; Docker Engine does not.

## Who it is for

- **Backend developers** whose service needs more than itself to start.
- **New team members**, and frontend developers who only want the backend to run.
- **New projects** that are not ready to pay for cloud environments.
- **Platform teams** that want to publish stand-ins for internal services once, for every repository.

It is for development and tests, not for production. Emulators are not the real service, so keep a
stage in the cloud for the last check before a release.

## Where it runs

Version 1.0.0 was tried by a person on Windows 11, on macOS with Apple silicon, and on Ubuntu 24.04 in WSL 2.
The [support matrix](docs/support-matrix.md) says exactly what was verified and what was not. Podman is not
supported.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to build and test. The parts of the repository:

| Path | Purpose |
|---|---|
| `packages/` | `core` (model and planning), `runtime-docker`, `catalog` (built-in assets), `cli`, `testkit` |
| `docs/` | User documentation and the website |
| `examples/` | A Spring Boot service with six dependencies |
| `templates/` | Starting point for a registry of your own |
| `specs/`, `stages/` | What was to be built, in which order, with acceptance criteria |
| `PROGRESS.md`, `DECISIONS.md` | What is done, and why it was done this way |

## License

[Apache-2.0](LICENSE). The images lamctl starts have licenses of their own; it asks where one has to be accepted.

# lamctl

## 1.0.0

The first release.

- `lam.yaml` declares what a project depends on, `lam.lock` pins definitions and images by digest.
- 15 built-in assets: PostgreSQL, MySQL, MongoDB, Redis, RabbitMQ, Kafka, MinIO, Mailpit, Keycloak, HTTP mocks
  with WireMock, OpenAPI mocks with Prism, Azurite, and the emulators for Azure Service Bus, Event Hubs and
  Cosmos DB.
- Assets of your own, from files, Git repositories, npm packages and registries.
- `lamctl up`, `lamctl run` and generated files for dotenv, Spring Boot, JSON and shells.
- Seeds, resets, snapshots and restores.
- APIs can be recorded once and replayed without the network.
- `lamctl pull` and `lamctl bundle` prepare for work without a network.
- `lamctl init --interactive`, `lamctl import compose`, `lamctl status --watch` and completion for four shells.

See the support matrix for the systems it has been tested on.

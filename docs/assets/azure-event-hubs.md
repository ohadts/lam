# Azure Event Hubs emulator

<!-- Generated from packages/catalog/assets/azure-event-hubs/README.md by `pnpm generate`. Do not edit. -->

Event hubs over AMQP and the Kafka protocol, with the emulator of Microsoft.

```sh
lamctl install azure-event-hubs --as events
```

## Accepting the licence

The images may only be used after accepting the licence of Microsoft. `lamctl` asks once per person and
machine, and remembers the answer in `~/.lam/config.yaml`. Without a terminal, such as in CI, set
`LAM_ACCEPT_EULA=azure-event-hubs` after reading it. `--yes` does not accept licences.

## Parameters

| Name | Default | Description |
|---|---|---|
| `hubs` | `[{ name: events }]` | Event hubs, 1 to 10, see below |

## Hubs

```yaml
assets:
  events:
    use: azure-event-hubs
    with:
      hubs:
        - audit
        - { name: orders, partitions: 4, consumerGroups: [billing] }
```

The consumer group `$Default` always exists.

## Storage

The emulator keeps its metadata in Azurite. lamctl adds a private instance, unless the project has an
`azurite` instance already, which is then shared. To choose one of several:

```yaml
assets:
  storage: { use: azurite }
  events:
    use: azure-event-hubs
    with: { _requires: { storage: storage } }
```

## Outputs

| Name | Secret |
|---|---|
| `namespace` |  |
| `host` |  |
| `port` |  |
| `connectionString` |  |
| `kafkaBootstrap` |  |
| `kafkaConnectionString` |  |

The key in the connection string is a fixed text of the emulator, so it is no secret.

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `AZURE_EVENTHUBS_CONNECTION_STRING` | output `connectionString` |
| `AZURE_EVENTHUBS_KAFKA_BOOTSTRAP_SERVERS` | output `kafkaBootstrap` |
| `AZURE_EVENTHUBS_KAFKA_CONNECTION_STRING` | output `kafkaConnectionString` |

For Spring Boot with [Spring Cloud Azure](https://learn.microsoft.com/azure/developer/java/spring-framework/) (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.cloud.azure.eventhubs.connection-string` | output `connectionString` |

## Kafka clients

Use `security.protocol=SASL_PLAINTEXT` and `sasl.mechanism=PLAIN` with the user name
`$ConnectionString` and the output `kafkaConnectionString` as password. The topic is the name of the
hub. With `connectionString` the client can sign in, but is then sent to the port for AMQP.

## Seed

None. Hubs and consumer groups come from the parameters.

## Snapshot

None. The emulator loses all events when it stops.

## Gotchas

- Kafka clients can only produce and consume. Admin and Streams APIs do not work.
- Checkpoint stores of your application need a container in Azurite; declare it there.
- Docker should have at least 2 GB of memory. lamctl warns when it has less.
- Telemetry and update checks: none remain that Microsoft documents a switch for. The licence of the
  emulator says what may be sent to Microsoft.

## Upstream licence

The emulator is proprietary, for development and tests only:
[licence](https://github.com/Azure/azure-event-hubs-emulator-installer/blob/main/EMULATOR_EULA.md).

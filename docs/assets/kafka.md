# Apache Kafka

<!-- Generated from packages/catalog/assets/kafka/README.md by `pnpm generate`. Do not edit. -->

Event streaming platform, one broker without ZooKeeper.

```sh
lamctl install kafka
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `topics` | `[]` | Topics to create. More partitions are added when the number grows |

## Topics

```yaml
assets:
  kafka:
    use: kafka
    with:
      topics:
        - { name: orders, partitions: 3 }
        - { name: audit }
```

## Outputs

| Name | Secret |
|---|---|
| `host` |  |
| `port` |  |
| `bootstrapServers` |  |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `KAFKA_BOOTSTRAP_SERVERS` | output `bootstrapServers` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.kafka.bootstrap-servers` | output `bootstrapServers` |

## Seed

None. Topics come from the parameters.

## Snapshot

A copy of the data volume.

## Gotchas

- Kafka tells clients where to connect. Programs on your machine get `127.0.0.1` and the host port, and
  containers get `<instance>-main:9092`. Always use the output `bootstrapServers`.
- Other machines cannot use Kafka, also with `settings.bindAddress: 0.0.0.0`.
- Topics are created and extended, but never removed or made smaller.
- Kafka also creates topics when a program first uses them.
- Telemetry and update checks: Kafka has none.

## Upstream licence

Apache Kafka is distributed under the [Apache Licence 2.0](https://www.apache.org/licenses/LICENSE-2.0).

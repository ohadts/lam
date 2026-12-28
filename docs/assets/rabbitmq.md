# RabbitMQ

<!-- Generated from packages/catalog/assets/rabbitmq/README.md by `pnpm generate`. Do not edit. -->

Message broker (AMQP 0-9-1) with a management interface.

```sh
lamctl install rabbitmq --as mq --with queues=orders,invoices
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `user` | `lam` | Administrator |
| `password` | `lam` | Password of the user |
| `vhost` | `/` | Virtual host for everything below |
| `queues` | `[]` | Names, or objects with name, durable (true) and arguments |
| `exchanges` | `[]` | Names, or objects with name, type (direct), durable (true) and arguments |
| `bindings` | `[]` | From an exchange to a queue, or to another exchange |

## Topology

```yaml
assets:
  mq:
    use: rabbitmq
    with:
      queues:
        - orders
        - { name: audit, durable: false, arguments: { x-max-length: 1000 } }
      exchanges:
        - { name: events, type: topic }
      bindings:
        - { source: events, destination: orders, routingKey: "order.*" }
```

## Outputs

| Name | Secret |
|---|---|
| `host` |  |
| `port` |  |
| `user` |  |
| `password` | yes |
| `vhost` |  |
| `amqpUrl` | yes |
| `mgmtUrl` |  |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `RABBITMQ_URL` | output `amqpUrl` |
| `RABBITMQ_HOST` | output `host` |
| `RABBITMQ_PORT` | output `port` |
| `RABBITMQ_USER` | output `user` |
| `RABBITMQ_PASSWORD` | output `password` |
| `RABBITMQ_VHOST` | output `vhost` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.rabbitmq.host` | output `host` |
| `spring.rabbitmq.port` | output `port` |
| `spring.rabbitmq.username` | output `user` |
| `spring.rabbitmq.password` | output `password` |
| `spring.rabbitmq.virtual-host` | output `vhost` |

## Seed

None. Queues, exchanges and bindings come from the parameters.

## Snapshot

A copy of the data volume.

## Gotchas

- RabbitMQ adds what the parameters describe whenever it starts, but never removes anything. A queue
  you take out of `lam.yaml` stays until you delete it or run `lamctl down mq --volumes`.
- An existing queue or exchange keeps its settings. Delete it first to change them.
- `lamctl open mq` opens the management interface. Sign in with `user` and `password`.
- AMQP 1.0, MQTT and STOMP are not enabled.
- Telemetry and update checks: RabbitMQ has none.

## Upstream licence

RabbitMQ is distributed under the [MPL 2.0](https://www.rabbitmq.com/mpl.html).

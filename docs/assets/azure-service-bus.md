# Azure Service Bus emulator

<!-- Generated from packages/catalog/assets/azure-service-bus/README.md by `pnpm generate`. Do not edit. -->

Queues, topics and subscriptions, with the emulator of Microsoft and the SQL Server it needs.

```sh
lamctl install azure-service-bus --as bus
```

## Accepting the licence

The images may only be used after accepting the licence of Microsoft. `lamctl` asks once per person and
machine, and remembers the answer in `~/.lam/config.yaml`. Without a terminal, such as in CI, set
`LAM_ACCEPT_EULA=azure-service-bus` after reading it. `--yes` does not accept licences.

## Parameters

| Name | Default | Description |
|---|---|---|
| `queues` | `[]` | Queues, see below |
| `topics` | `[]` | Topics with their subscriptions, see below |
| `sqlPassword` | `Lam-Local-1433` | Password of the internal SQL Server: at least 8 characters, with letters, digits and symbols |

## Queues and topics

A name is enough. An object changes the settings:

```yaml
assets:
  bus:
    use: azure-service-bus
    with:
      queues:
        - orders.created
        - name: invoices
          maxDeliveryCount: 5 # 1 to 10, default 3
          lockDuration: PT2M # at most PT5M, default PT1M
          timeToLive: PT30M # at most PT1H, which is the default
          deadLetterOnExpiration: true
          requiresSession: false
          duplicateDetection: false
          forwardDeadLettersTo: orders.created
      topics:
        - name: payments
          subscriptions:
            - orders-svc
            - name: large
              rules:
                - { name: size, sql: "amount > 1000" }
            - name: eu
              rules:
                - { name: region, correlation: { Properties: { region: eu } } }
```

After a change, `lamctl up` replaces the emulator and leaves SQL Server running.

## Outputs

| Name | Secret |
|---|---|
| `namespace` |  |
| `host` |  |
| `port` |  |
| `connectionString` |  |
| `adminConnectionString` |  |

The key in the connection strings is a fixed text of the emulator, so they are no secret.

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `AZURE_SERVICEBUS_CONNECTION_STRING` | output `connectionString` |

For Spring Boot with [Spring Cloud Azure](https://learn.microsoft.com/azure/developer/java/spring-framework/) (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.cloud.azure.servicebus.connection-string` | output `connectionString` |

## Seed

None. Queues and topics come from the parameters.

## Snapshot

None. The emulator loses all messages when it stops.

## Gotchas

- Docker should have at least 4 GB of memory. lamctl warns when it has less.
- SQL Server has no image for ARM, so Docker emulates it there, which is slower. On Macs with Apple
  silicon, keep Rosetta switched on in the settings of Docker Desktop.
- At most 50 queues and topics together. There is one namespace, `sbemulatorns`.
- Libraries that create queues themselves need `adminConnectionString`. What they create is gone after
  a restart.
- The emulator has no JMS, large messages, partitioned entities or AMQP over WebSockets.
- Telemetry and update checks: none remain that Microsoft documents a switch for. The licences of
  the emulator and SQL Server say what may be sent to Microsoft. When SQL Server starts, it asks
  `169.254.169.254` whether it runs on a virtual machine in Azure. It works without an answer.

## Upstream licence

The emulator and SQL Server are proprietary. Their licences allow development and tests only:
[Service Bus emulator](https://github.com/Azure/azure-service-bus-emulator-installer/blob/main/EMULATOR_EULA.txt),
[SQL Server on Linux](https://go.microsoft.com/fwlink/?LinkId=746388).

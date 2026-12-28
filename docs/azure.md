# Azure locally

lamctl runs the emulators for Azure Storage, Service Bus, Event Hubs and Cosmos DB, creates what your
application expects in them, and writes the connection settings for it.

```yaml
lamVersion: 1
name: orders-service

assets:
  storage:
    use: azurite
    with: { containers: [invoices] }
  bus:
    use: azure-service-bus
    with:
      queues: [orders.created]
      topics: [{ name: payments, subscriptions: [orders-svc] }]
  events:
    use: azure-event-hubs
    with: { hubs: [{ name: clicks, partitions: 2 }] }
  cosmos:
    use: azure-cosmos
    with:
      protocol: https
      databases: [{ name: shop, containers: [{ name: orders, partitionKey: /customerId }] }]

env:
  outputs:
    - { format: spring-yaml, path: src/main/resources/application-lam.yml }
```

Every parameter and output is described in the README of the asset, see `lamctl info <asset>`.

| Asset               | Docker memory | ARM (Apple silicon)                     | Keeps data after `lamctl down` |
| ------------------- | ------------- | --------------------------------------- | ------------------------------ |
| `azurite`           | any           | yes                                     | yes                            |
| `azure-service-bus` | 4 GB          | no, because SQL Server has no ARM image | no                             |
| `azure-event-hubs`  | 2 GB          | yes                                     | no                             |
| `azure-cosmos`      | 3 GB          | yes                                     | yes                            |

lamctl warns when Docker has less memory.

## Licences

The emulators of Service Bus, Event Hubs and Cosmos DB may only be used after accepting the licence of
Microsoft. lamctl shows where to read it and asks before it downloads anything. The answer is remembered
in `~/.lam/config.yaml` for all your projects, and never in a project: everyone decides for themselves.

Without a terminal, for example in CI, name the licences you accepted:

```sh
LAM_ACCEPT_EULA=azure-service-bus,azure-event-hubs,azure-cosmos lamctl up
```

The variable counts for one run and is not remembered. `--yes` does not accept licences.

## Spring Boot

With [Spring Cloud Azure](https://learn.microsoft.com/azure/developer/java/spring-framework/) and the
file above, start the application with the profile `lam`. lamctl fills in:

```yaml
spring:
  cloud:
    azure:
      storage:
        blob: { connection-string: …, endpoint: … }
        queue: { connection-string: …, endpoint: … }
      servicebus: { connection-string: … }
      eventhubs: { connection-string: … }
      cosmos: { endpoint: …, key: …, connection-mode: gateway, endpoint-discovery-enabled: false }
```

The names were checked against Spring Cloud Azure 7.6.0. Names of queues, topics, hubs, containers and
the Cosmos database belong to the configuration of your application. `lamctl run -- ./mvnw spring-boot:run`
starts what is needed first.

The Service Bus emulator has no JMS, so `spring-cloud-azure-starter-servicebus-jms` does not work with it.

## The certificate of Cosmos DB

The Java library needs `protocol: https`, and has to trust the certificate of the emulator. Make a
truststore for the project instead of changing the one of the JDK. The
certificate is part of the image, so repeat this after an update of the asset, and trust it in
development only: everyone has the same one.

macOS and Linux:

```sh
cp "$JAVA_HOME/lib/security/cacerts" .lam/truststore.p12 && chmod u+w .lam/truststore.p12
keytool -importcert -noprompt -alias lam-cosmos -file "$(lamctl outputs cosmos cert)" \
  -keystore .lam/truststore.p12 -storepass changeit
```

Windows (PowerShell):

```powershell
Copy-Item "$env:JAVA_HOME\lib\security\cacerts" .lam\truststore.p12
keytool -importcert -noprompt -alias lam-cosmos -file (lamctl outputs cosmos cert) -keystore .lam\truststore.p12 -storepass changeit
```

Then start the application with:

```text
-Djavax.net.ssl.trustStore=.lam/truststore.p12 -Djavax.net.ssl.trustStorePassword=changeit
```

## Kafka clients with Event Hubs

The output `kafkaBootstrap` is the address. Set `security.protocol` to `SASL_PLAINTEXT`,
`sasl.mechanism` to `PLAIN`, the user name to `$ConnectionString`, and the password to the output
`kafkaConnectionString`. It differs from `connectionString` in the port.

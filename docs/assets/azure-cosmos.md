# Azure Cosmos DB emulator

<!-- Generated from packages/catalog/assets/azure-cosmos/README.md by `pnpm generate`. Do not edit. -->

Cosmos DB with the NoSQL API and its Data Explorer, with the Linux emulator of Microsoft.

```sh
lamctl install azure-cosmos --as cosmos
lamctl open cosmos
```

## Accepting the licence

The images may only be used after accepting the licence of Microsoft. `lamctl` asks once per person and
machine, and remembers the answer in `~/.lam/config.yaml`. Without a terminal, such as in CI, set
`LAM_ACCEPT_EULA=azure-cosmos` after reading it. `--yes` does not accept licences.

The terms are in the image. This prints them without starting the emulator:

```sh
docker run --rm --entrypoint cat mcr.microsoft.com/cosmosdb/linux/azure-cosmos-emulator:vnext-EN20261123 /EULA-Container.txt
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `protocol` | `http` | `http` or `https`. The Java and .NET libraries need `https` |
| `databases` | `[]` | Databases and containers to create |

## Databases

```yaml
assets:
  cosmos:
    use: azure-cosmos
    with:
      databases:
        - name: shop
          containers:
            - { name: orders, partitionKey: /customerId }
```

## Outputs

| Name | Secret |
|---|---|
| `endpoint` |  |
| `key` |  |
| `connectionString` |  |

The key is published by Microsoft and the same for everyone, so it is no secret.
`lamctl outputs cosmos cert` copies the certificate for `https` and prints where it is.

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `AZURE_COSMOS_ENDPOINT` | output `endpoint` |
| `AZURE_COSMOS_KEY` | output `key` |
| `AZURE_COSMOS_CONNECTION_STRING` | output `connectionString` |

For Spring Boot with [Spring Cloud Azure](https://learn.microsoft.com/azure/developer/java/spring-framework/) (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.cloud.azure.cosmos.endpoint` | output `endpoint` |
| `spring.cloud.azure.cosmos.key` | output `key` |
| `spring.cloud.azure.cosmos.connection-mode` | `gateway`, the only mode the emulator has |
| `spring.cloud.azure.cosmos.endpoint-discovery-enabled` | `false` |

## Seed

None. Databases and containers come from the parameters.

## Snapshot

A copy of the data volume.

## Gotchas

- Clients have to use gateway mode, and must not look for other endpoints. In JavaScript that is
  `connectionPolicy: { enableEndpointDiscovery: false }`.
- With `https`, clients have to trust the certificate. The guide
  "Azure locally" (`docs/azure.md`) shows it for Java. The certificate is part of the image, valid for a
  year, and the same for everyone, so trust it in development only.
- Docker should have at least 3 GB of memory. lamctl warns when it has less.
- The emulator covers only part of Cosmos DB. Microsoft keeps a
  [list of features](https://learn.microsoft.com/azure/cosmos-db/emulator-linux#feature-support).
- Telemetry and update checks: none remain. The emulator sends usage data by default; lamctl turns that
  off.

## Upstream licence

The emulator is proprietary, see above.

# Azurite

<!-- Generated from packages/catalog/assets/azurite/README.md by `pnpm generate`. Do not edit. -->

Azure Storage on your machine: blobs, queues and tables.

```sh
lamctl install azurite --as storage
```

```yaml
assets:
  storage:
    use: azurite
    with:
      containers: [invoices]
      queues: [jobs]
      tables: [orders]
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `containers` | `[]` | Blob containers to create |
| `queues` | `[]` | Queues to create |
| `tables` | `[]` | Tables to create |

## Outputs

| Name | Secret |
|---|---|
| `accountName` |  |
| `accountKey` |  |
| `blobEndpoint` |  |
| `queueEndpoint` |  |
| `tableEndpoint` |  |
| `connectionString` |  |

The account and its key are published by Microsoft and the same for everyone, so they are no secret.

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `AZURE_STORAGE_CONNECTION_STRING` | output `connectionString` |

For Spring Boot with [Spring Cloud Azure](https://learn.microsoft.com/azure/developer/java/spring-framework/) (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.cloud.azure.storage.blob.connection-string` | output `connectionString` |
| `spring.cloud.azure.storage.blob.endpoint` | output `blobEndpoint` |
| `spring.cloud.azure.storage.queue.connection-string` | output `connectionString` |
| `spring.cloud.azure.storage.queue.endpoint` | output `queueEndpoint` |

## Seed

None. Containers, queues and tables come from the parameters.

## Snapshot

A copy of the data volume.

## Gotchas

- Names removed from the parameters stay until `lamctl reset`.
- Only HTTP with the account key works. Sign-in with Microsoft Entra ID needs HTTPS.
- Requests from newer client libraries are accepted without a version check. A feature the emulator
  does not have fails when it is used.
- Telemetry and update checks: none remain. Azurite sends usage data by default; lamctl turns that off.

## Upstream licence

Azurite is distributed under the [MIT Licence](https://github.com/Azure/Azurite/blob/main/LICENSE).

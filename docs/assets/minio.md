# MinIO

<!-- Generated from packages/catalog/assets/minio/README.md by `pnpm generate`. Do not edit. -->

Object storage with the S3 API.

```sh
lamctl install minio --as storage --with buckets=invoices,uploads
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `accessKey` | `lam-access` | At least 3 characters |
| `secretKey` | `lam-secret` | At least 8 characters |
| `buckets` | `["app"]` | Buckets to create; the outputs point to the first |

## Outputs

| Name | Secret |
|---|---|
| `host` |  |
| `port` |  |
| `endpoint` |  |
| `accessKey` |  |
| `secretKey` | yes |
| `region` |  |
| `bucket` |  |
| `consoleUrl` |  |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `AWS_ENDPOINT_URL_S3` | output `endpoint` |
| `AWS_ACCESS_KEY_ID` | output `accessKey` |
| `AWS_SECRET_ACCESS_KEY` | output `secretKey` |
| `AWS_REGION` | output `region` |
| `S3_BUCKET` | output `bucket` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.cloud.aws.s3.endpoint` | output `endpoint` |
| `spring.cloud.aws.s3.path-style-access-enabled` | `true` |
| `spring.cloud.aws.credentials.access-key` | output `accessKey` |
| `spring.cloud.aws.credentials.secret-key` | output `secretKey` |
| `spring.cloud.aws.region.static` | output `region` |

## Seed

`files`: a folder whose content is copied into the first bucket.

## Snapshot

A copy of the data volume.

## Gotchas

- The MinIO project no longer publishes images. This asset uses the one of the
  [community fork](https://github.com/pgsty/minio), which follows the same source.
- Some S3 clients put the bucket in the host name, which cannot work with `127.0.0.1`. Turn on path
  style access, as the Spring settings do.
- Buckets are created, but never removed.
- `lamctl open storage` opens the console. Sign in with `accessKey` and `secretKey`.
- Telemetry and update checks: none remain. The update check and call home are turned off.

## Upstream licence

MinIO is distributed under the [AGPLv3](https://github.com/minio/minio/blob/master/LICENSE).

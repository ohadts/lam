# MongoDB

<!-- Generated from packages/catalog/assets/mongo/README.md by `pnpm generate`. Do not edit. -->

Document database.

```sh
lamctl install mongo@7.0 --as docs --with replicaSet=true
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `version` | `7.0` | Release series (`7.0`, `8.0`) |
| `user` | `lam` | Administrator |
| `password` | `lam` | Password of the user |
| `database` | `app` | Database the outputs point to |
| `replicaSet` | `false` | Run as a replica set of one, which transactions and change streams need |

## Outputs

| Name | Secret |
|---|---|
| `host` |  |
| `port` |  |
| `user` |  |
| `password` | yes |
| `database` |  |
| `url` | yes |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `MONGODB_URL` | output `url` |
| `MONGODB_HOST` | output `host` |
| `MONGODB_PORT` | output `port` |
| `MONGODB_USER` | output `user` |
| `MONGODB_PASSWORD` | output `password` |
| `MONGODB_DATABASE` | output `database` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.mongodb.uri` | output `url` |
| `spring.data.mongodb.uri` | output `url` |

## Seed

- `js`: a folder of `*.js` files that `mongosh` runs in alphabetical order.
- `json`: a folder of `*.json` files, each an array of documents. `mongoimport` replaces the
  collection with the name of the file.

## Snapshot

A copy of the data volume.

## Gotchas

- Transactions and change streams need `replicaSet: true`.
- The URL contains `directConnection=true`, because the only member of the replica set calls itself
  `localhost:27017`, which is not where your application reaches it.
- `user` and `password` only take effect while the data is empty.
- MongoDB needs a processor with AVX, or ARMv8.2-A on ARM machines.
- Telemetry and update checks: none remain. Those of `mongosh` are turned off.

## Upstream licence

MongoDB Community Server is distributed under the
[SSPLv1](https://www.mongodb.com/legal/licensing/server-side-public-license).

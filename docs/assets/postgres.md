# PostgreSQL

<!-- Generated from packages/catalog/assets/postgres/README.md by `pnpm generate`. Do not edit. -->

Relational database.

```sh
lamctl install postgres@16 --as db --with databases=app,reports
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `version` | `16` | Major version (`14`, `15`, `16`, `17`) |
| `user` | `lam` | Superuser |
| `password` | `lam` | Password of the user |
| `databases` | `["app"]` | Databases to create; the outputs point to the first |
| `extensions` | `[]` | Created in every database; must be part of the image |

## Outputs

| Name | Secret |
|---|---|
| `host` |  |
| `port` |  |
| `user` |  |
| `password` | yes |
| `database` |  |
| `url` | yes |
| `jdbcUrl` |  |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `DATABASE_URL` | output `url` |
| `PGHOST` | output `host` |
| `PGPORT` | output `port` |
| `PGUSER` | output `user` |
| `PGPASSWORD` | output `password` |
| `PGDATABASE` | output `database` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.datasource.url` | output `jdbcUrl` |
| `spring.datasource.username` | output `user` |
| `spring.datasource.password` | output `password` |

## Seed

`sql`: a folder of `*.sql` files. They run in alphabetical order with `psql` against the first
database, and stop at the first error. Use `\connect` to reach another database.

## Snapshot

A logical dump of all roles and databases with `pg_dumpall` and `pg_dump`.

## Gotchas

- `databases` and `extensions` only take effect while the data is empty. To apply a later change, run
  the SQL yourself (`lamctl shell db`) or start over with `lamctl down db --volumes`.
- `user`, `password` and `version` belong to the stored data too. lamctl refuses to start another major
  version on existing data.
- Only extensions in the official Alpine image are available, such as `pgcrypto` and `uuid-ossp`.
- Telemetry and update checks: PostgreSQL has none.

## Upstream licence

PostgreSQL is distributed under the [PostgreSQL Licence](https://www.postgresql.org/about/licence/).

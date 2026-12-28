# MySQL

<!-- Generated from packages/catalog/assets/mysql/README.md by `pnpm generate`. Do not edit. -->

Relational database.

```sh
lamctl install mysql@8.4 --as db --with databases=app,reports
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `version` | `8.4` | Release series |
| `user` | `lam` | Has all rights on the databases below; root has the same password |
| `password` | `lam` | Password of the user and of root, without quotes (`'`) and backslashes |
| `databases` | `["app"]` | Databases to create; the outputs point to the first |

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
| `MYSQL_HOST` | output `host` |
| `MYSQL_PORT` | output `port` |
| `MYSQL_USER` | output `user` |
| `MYSQL_PASSWORD` | output `password` |
| `MYSQL_DATABASE` | output `database` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.datasource.url` | output `jdbcUrl` |
| `spring.datasource.username` | output `user` |
| `spring.datasource.password` | output `password` |

## Seed

`sql`: a folder of `*.sql` files. They run in alphabetical order in the first database, and stop at
the first error.

## Snapshot

A copy of the data volume.

## Gotchas

- `user`, `password` and `databases` only take effect while the data is empty. To apply a later change,
  run the SQL yourself (`lamctl shell db`) or start over with `lamctl down db --volumes`.
- Connector/J encrypts the connection by itself. If you turn that off, add
  `allowPublicKeyRetrieval=true` to the JDBC URL.
- The first start prepares the data and can take half a minute.
- Telemetry and update checks: the community server has none.

## Upstream licence

MySQL Community Server is distributed under the [GPLv2](https://www.mysql.com/about/legal/licensing/).

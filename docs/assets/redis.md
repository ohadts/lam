# Redis

<!-- Generated from packages/catalog/assets/redis/README.md by `pnpm generate`. Do not edit. -->

In-memory data store and cache.

```sh
lamctl install redis@7 --as cache --with persistence=aof
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `version` | `7` | Major version (`7`, `8`) |
| `password` |  | No password when left out |
| `persistence` | `none` | Whether data survives a restart (aof) or not (none) (`none`, `aof`) |

## Outputs

| Name | Secret |
|---|---|
| `host` |  |
| `port` |  |
| `password` | yes |
| `url` | yes |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `REDIS_URL` | output `url` |
| `REDIS_HOST` | output `host` |
| `REDIS_PORT` | output `port` |
| `REDIS_PASSWORD` | output `password` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.data.redis.host` | output `host` |
| `spring.data.redis.port` | output `port` |
| `spring.data.redis.password` | output `password` |

## Seed

`commands`: a file with one Redis command per line, such as `SET greeting hello`. It is sent with
`redis-cli --pipe`.

## Snapshot

A copy of the data volume.

## Gotchas

- With `persistence: none` the data is gone when the container is replaced or restarted.
- The user in the URL is `default`, the one Redis itself uses. Some clients, such as `redis-cli`, reject a URL with a password and no user. Without a password the URL is `redis://default:@host:port`.
- Pass the password yourself when you run a client other than with `lamctl shell`, for example
  `lamctl exec cache -- redis-cli -a <password>`.
- Telemetry and update checks: Redis has none.

## Upstream licence

Redis 7.4 is distributed under the [RSALv2 or the SSPLv1](https://redis.io/legal/licenses/), Redis 8 also
under the AGPLv3.

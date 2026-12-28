# OpenAPI mock (Prism)

<!-- Generated from packages/catalog/assets/openapi-mock/README.md by `pnpm generate`. Do not edit. -->

Answers requests with the examples of an OpenAPI 2.0, 3.0 or 3.1 description, and checks that the
requests fit it.

```sh
lamctl install openapi-mock --as petstore --with spec=./api/petstore.yaml
```

## Parameters

| Name | Default | |
|---|---|---|
| `spec` | required | Path in the project, or a URL. References to other documents are followed. |
| `dynamic` | `false` | Make up new data for every response instead of using the examples |
| `validateRequests` | `true` | Reject requests that do not fit the description with status 422 |

## Outputs

| Name | Secret |
|---|---|
| `baseUrl` |  |

## Env vars

Names contain the instance: `petstore` becomes `PETSTORE_BASE_URL`.

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `${instance.envName}_BASE_URL` | output `baseUrl` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `lam.mocks.${instance.name}.base-url` | output `baseUrl` |

Spring has no property of its own for this. Read this one in your configuration.

## Seed

None.

## Snapshot

None. The mock remembers nothing: a `POST` does not change what a later `GET` returns.

## Gotchas

- A description from a URL is downloaded once, with everything it refers to, and locked in
  `lam.lock`. Accept a newer one with `lamctl update <instance>`.
- Changes to a description in the project take effect with the next `lamctl up`.
- Choose another response with the header `Prefer: code=404` or `Prefer: example=name`.
- With `validateRequests` off, lamctl removes parameters, request bodies and security from its copy
  of the description, because Prism always checks what is there.
- The image exists for `linux/amd64` only. On Macs with Apple silicon, Docker Desktop emulates it,
  which is slower.
- Telemetry and update checks: Prism has none.

## Upstream licence

Prism is distributed under the
[Apache License 2.0](https://github.com/stoplightio/prism/blob/master/LICENSE).

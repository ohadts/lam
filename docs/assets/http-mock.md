# HTTP mock (WireMock)

<!-- Generated from packages/catalog/assets/http-mock/README.md by `pnpm generate`. Do not edit. -->

Stands in for an HTTP API of someone else. Write its answers by hand, or record them once from the
real API and replay them offline from then on.

```sh
lamctl install http-mock --as payments-api
lamctl mock record payments-api --target https://sandbox.payments.example
# send some requests to the mock, then:
lamctl mock replay payments-api
```

## Parameters

| Name | Default | |
|---|---|---|
| `mappings` | `lam/mocks/<instance>` | Folder of the project with `mappings/` and `__files/`. lamctl creates it. |
| `recordTarget` |  | Address of the real API, for `lamctl mock record` without `--target` |
| `globalResponseTemplating` | `false` | Treat every response as a template. Otherwise only those with `"transformers": ["response-template"]`. |
| `latency` | `0` | Milliseconds to wait before every response |
| `strict` | `true` | Answer unknown requests with 404 and the closest stub. When off, they get an empty 200. |

## Outputs

| Name | Secret |
|---|---|
| `baseUrl` |  |
| `adminUrl` |  |

## Env vars

Names contain the instance: `payments-api` becomes `PAYMENTS_API_BASE_URL`.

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

None. The files in `mappings/` and `__files/` are the content; commit them.

## Snapshot

None.

## Gotchas

- Files are read when the container starts. After editing them, run `lamctl mock replay <instance>`,
  which loads them without a restart.
- Hand-written stubs win over recorded ones, because recorded ones have a higher `priority` number.
- Only the headers `Authorization` and `X-Api-Key` are compared with a recorded request, and those
  listed in `mockRecord.captureHeaders`. Their secret values are not saved, so on replay any value
  is accepted, but the header must be there.
- Recorded answers contain `__LAM_REDACTED__` where a secret was. Check recordings before you
  commit them: lamctl recognizes secrets by the names of fields and typical formats, not by meaning.
- lamctl refuses to save content it cannot search for secrets, such as uploads with `multipart` or
  archives. Write such stubs by hand.
- The admin interface below `/__admin` has no password. It is only reachable from this machine
  unless you change `settings.bindAddress`.
- Telemetry and update checks: WireMock has none.

## Upstream licence

WireMock is distributed under the
[Apache License 2.0](https://github.com/wiremock/wiremock/blob/master/LICENSE.txt).

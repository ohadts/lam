# Mailpit

<!-- Generated from packages/catalog/assets/mailpit/README.md by `pnpm generate`. Do not edit. -->

Mail server for development that keeps every message and shows it in the browser.

```sh
lamctl install mailpit --as mail
```

## Parameters

None.

## Outputs

| Name | Secret |
|---|---|
| `smtpHost` |  |
| `smtpPort` |  |
| `uiUrl` |  |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `SMTP_HOST` | output `smtpHost` |
| `SMTP_PORT` | output `smtpPort` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.mail.host` | output `smtpHost` |
| `spring.mail.port` | output `smtpPort` |

## Seed

None.

## Snapshot

None. Messages are kept in the container and are gone when it is replaced.

## Gotchas

- Every message ends up here, whatever its address is. Nothing is delivered.
- Any user name and password is accepted, and there is no TLS. Turn off `starttls` if your client
  requires it.
- Fonts and stylesheets that a message loads from the internet are blocked in the preview.
- Telemetry and update checks: none remain. The version check is turned off.

## Upstream licence

Mailpit is distributed under the [MIT Licence](https://github.com/axllent/mailpit/blob/develop/LICENSE).

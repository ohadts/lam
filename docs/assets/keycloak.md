# Keycloak

<!-- Generated from packages/catalog/assets/keycloak/README.md by `pnpm generate`. Do not edit. -->

Identity provider (OpenID Connect, OAuth 2.0 and SAML) in development mode.

```sh
lamctl install keycloak --as auth --with realmImport=config/realm.json --with realm=shop
```

## Parameters

| Name | Default | Description |
|---|---|---|
| `adminUser` | `admin` | Administrator |
| `adminPassword` | `admin` | Password of the administrator |
| `realmImport` |  | Exported realm (JSON) in the project, imported unless the realm already exists |
| `realm` | `master` | Realm the outputs point to; set it to the name inside realmImport |

## Outputs

| Name | Secret |
|---|---|
| `host` |  |
| `port` |  |
| `adminUrl` |  |
| `adminUser` |  |
| `adminPassword` | yes |
| `realm` |  |
| `issuerUrl` |  |
| `jwksUrl` |  |

## Env vars

In `dotenv` and the other formats:

| Variable | Value |
|---|---|
| `OIDC_ISSUER_URL` | output `issuerUrl` |
| `OIDC_JWKS_URL` | output `jwksUrl` |

For Spring Boot (`spring-yaml`, `spring-properties`):

| Property | Value |
|---|---|
| `spring.security.oauth2.resourceserver.jwt.issuer-uri` | output `issuerUrl` |

## Seed

None. `realmImport` names an exported realm in your project. To export one, use
`kc.sh export --realm shop --file realm.json` or write the file by hand.

## Snapshot

A copy of the data volume.

## Gotchas

- A realm is imported once. If one with the same name exists, the file is ignored. Run
  `lamctl down auth --volumes` to import it again.
- `realm` has to be the name inside the file, because the outputs are made from it.
- The issuer in a token is the address it was requested from. A container that uses the internal
  address gets another issuer than your browser.
- This is the development mode of Keycloak: no TLS, and a built-in database.
- `adminUser` and `adminPassword` only take effect while the data is empty.
- Keycloak needs about half a minute to start.
- Telemetry and update checks: Keycloak has none.

## Upstream licence

Keycloak is distributed under the [Apache Licence 2.0](https://www.apache.org/licenses/LICENSE-2.0).

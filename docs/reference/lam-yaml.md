# lam.yaml

<!-- Generated from the schema project.v1.json by `pnpm generate`. Do not edit. -->

Every field of `lam.yaml`. [File formats](../files.md) explains how they work together.

## `lamVersion`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `lamVersion` | `1` | yes | Version of this file format |

## `name`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `name` | string | yes | Name of the project |

## `registries`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `registries` | map of string |  | Where assets of others come from: git+&lt;url> or npm:@&lt;scope>, by name |

## `assets`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `assets` | map |  | Everything the project needs, by instance name |
| `assets.<name>.use` | string | yes | Asset reference, such as postgres@16 |
| `assets.<name>.with` | map |  | Parameters of the asset |
| `assets.<name>.with._requires` | map of string |  | Which instance fills a requirement of the asset, when several could |
| `assets.<name>.ports` | map of integer (1 to 65535) |  | Host port pins by port name |
| `assets.<name>.seed` | map of string |  | Seed content by source name |
| `assets.<name>.enabled` | boolean | `true` | false keeps the instance declared but not started |

## `env`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `env` | map |  | The variables your application gets |
| `env.outputs` | list of map |  | Files lamctl writes |
| `env.outputs[].format` | `dotenv`, `shell`, `json`, `spring-properties`, `spring-yaml`, `dotnet-json` | yes | Syntax of the file |
| `env.outputs[].path` | string | yes | Where to write it, relative to lam.yaml |
| `env.vars` | map of string or number or boolean |  | Extra or overriding variables |
| `env.include` | list of string |  | Instances to export; default all enabled |
| `env.prefix` | map of string |  | Variable prefix per instance |

## `profiles`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `profiles` | map of list of string |  | Named lists of instances; the one called default applies when you name none |

## `settings`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `settings` | map |  | How lamctl behaves in this project |
| `settings.offline` | boolean |  | Never use the network, as with --offline |
| `settings.waitTimeout` | string |  | How long lamctl up waits until a service is ready, such as 2m |
| `settings.bindAddress` | string |  | Address the host ports listen on; default: 127.0.0.1 |
| `settings.portRange` | list of any value |  | First and last port lamctl may choose when the usual one is taken |

## `mockRecord`

| Field | Value | Default or required | Meaning |
| --- | --- | --- | --- |
| `mockRecord` | map |  | What recordings of real APIs keep, on top of the built-in protection |
| `mockRecord.stripHeaders` | list of string |  | Further headers that are never written to a file |
| `mockRecord.redact` | list of string |  | Case-insensitive field patterns |
| `mockRecord.captureHeaders` | list of string |  | Request headers that a stub has to match |

# File formats

LAM reads two files that you write: `lam.yaml`, which describes a project, and `*.lam.yaml`, which
defines a custom asset. Both are checked strictly. Unknown fields are errors, and LAM reports every
problem it finds with its line and column.

## Editor support

JSON Schemas for all formats are in [`packages/core/schema`](../packages/core/schema). With the
YAML language server, put a comment like this on the first line to get completion:

```yaml
# yaml-language-server: $schema=<path or URL>/project.v1.json
```

Use `project.v1.json` for `lam.yaml` and `asset.v1.json` for manifests.

## lam.yaml

| Field        | Meaning                                                                          |
| ------------ | -------------------------------------------------------------------------------- |
| `lamVersion` | Always `1`. Required.                                                            |
| `name`       | Project name: lowercase letters, digits and hyphens. Required.                   |
| `registries` | Extra registries by name: `git+<url>` or `npm:@<scope>`                          |
| `assets`     | Instances by name. `lam`, `all` and `self` are reserved.                         |
| `env`        | `outputs` (files to write), `vars`, `include` and `prefix`                       |
| `profiles`   | Named lists of instances. The one called `default` applies when you name none.   |
| `settings`   | `offline`, `waitTimeout`, `bindAddress` and `portRange`                          |
| `mockRecord` | `stripHeaders`, `redact` and `captureHeaders`, on top of the built-in protection |

An instance has `use` (required), `with` (parameters), `ports` (host port pins by port name),
`seed` and `enabled`.

### Asset references

| Form                              | Example                                                  |
| --------------------------------- | -------------------------------------------------------- |
| Built-in, with a software version | `postgres@16`                                            |
| Built-in, pinned to a manifest    | `postgres@manifest:1.2.0`                                |
| From a registry                   | `team/customer-profile@^2`                               |
| Local file                        | `./lam/assets/legacy-crm.lam.yaml`                       |
| Git                               | `git+https://github.com/acme/assets.git#assets/crm@v1.2` |
| npm                               | `npm:@team/lam-asset-foo@^1`                             |

For built-ins, `@16` selects the version of the software (PostgreSQL 16), not of LAM's manifest.
File paths use forward slashes on every operating system. URLs must not contain credentials.

## Expressions

Strings may contain `${…}` expressions:

| Expression                  | Result                                     |
| --------------------------- | ------------------------------------------ |
| `${params.databases[0]}`    | First item of a list                       |
| `${params.name ?? "app"}`   | The value, or `app` when there is none     |
| `${params.name \| upper}`   | Filtered value                             |
| `${assets.db.outputs.port}` | Output of an instance (only in `lam.yaml`) |
| `${env.HOME}`               | Variable of the host (only in `lam.yaml`)  |
| `$${HOME}`                  | The literal text `${HOME}`                 |

The filters are `upper`, `lower`, `json`, `base64`, `urlencode` and `join(",")`. A string that is
one single expression keeps the type of the value, so `${params.port}` stays a number.

`env.vars` in `lam.yaml` can use `assets` and `env`. Manifests can use `params`, `ports`,
`service`, `outputs`, `requires`, `instance`, `project` and `lam`, plus `seed` in seed steps.

## Errors

[Error codes](errors.md) lists every code with its exit code and what to do about it.

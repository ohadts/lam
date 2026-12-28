# File formats

lamctl reads two files that you write: `lam.yaml`, which describes a project, and `*.lam.yaml`, which
defines a custom asset. Both are checked strictly. Unknown fields are errors, and lamctl reports every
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

### Variables of the application

```yaml
env:
  outputs:
    - { format: dotenv, path: .env.lam }
  include: [db, reports] # default: every enabled instance
  prefix: { reports: REPORTS_ }
  vars:
    REPORTS_PORT_TEXT: "port ${assets.reports.outputs.port}"
```

- Every asset brings variables of its own, such as `DATABASE_URL`. Some have special ones for Spring
  or .NET. When two instances produce the same name, give one of them a `prefix`. Names that differ
  only in case count as the same on every operating system.
- `include` limits these automatic variables. `vars` adds to them or replaces them, in every format.
- An entry of `vars` that refers to an instance outside the selection is left out, with a notice.
- `outputs` lists the files [`lamctl up`](cli.md) writes. Do not edit them.

### Instances

An instance has `use` (required), `with` (parameters), `ports` (host port pins by port name),
`seed` and `enabled`.

### Seeds

```yaml
assets:
  db:
    use: postgres@16
    seed: { sql: ./db/init }
```

A seed is loaded once, when the data of the instance is new. Paths are relative to `lam.yaml`.

| Asset      | Sources                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------- |
| `postgres` | `sql`: a folder of `*.sql` files, run in the order of their names in the first database  |
| `mysql`    | `sql`: as for `postgres`                                                                 |
| `mongo`    | `js`: a folder of `*.js` for `mongosh`; `json`: a folder of `*.json`, one per collection |
| `redis`    | `commands`: a file with one command per line                                             |
| `minio`    | `files`: a folder that is copied into the first bucket                                   |

Scripts reach the container with Unix line endings, whatever your checkout has. Changing them later
does not touch existing data: [`lamctl reset`](cli.md) starts over.

### Requirements

Some assets need another one. If your project has exactly one enabled instance of it, that one is used.
With several, name one:

```yaml
assets:
  storage: { use: minio }
  archive: { use: minio }
  reports:
    use: ./lam/assets/reports.lam.yaml
    with:
      _requires: { files: storage } # the manifest calls it `files`
```

If there is none, some assets bring their own. It is not in `lam.yaml`, but `lamctl list` shows it as
`reports-files (managed by reports)`. It starts and stops with its owner, and its data stays until you
delete it.

lamctl starts what an instance requires first, and refuses to stop or uninstall it while it is in use.
When it has to be replaced, the instances that use it are restarted with it.

### Asset references

| Form                              | Example                                                  |
| --------------------------------- | -------------------------------------------------------- |
| Built-in, with a software version | `postgres@16`                                            |
| Built-in, pinned to a manifest    | `postgres@manifest:1.2.0`                                |
| From a registry                   | `team/customer-profile@^2`                               |
| Local file                        | `./lam/assets/legacy-crm.lam.yaml`                       |
| Git                               | `git+https://github.com/acme/assets.git#assets/crm@v1.2` |
| npm                               | `npm:@team/lam-asset-foo@^1`                             |

For built-ins, `@16` selects the version of the software (PostgreSQL 16), not of lamctl's manifest.
File paths use forward slashes on every operating system. URLs must not contain credentials.

## lam.lock

lamctl writes this file. Commit it and do not edit it. For every instance it records the exact manifest,
the digests of all files the asset uses, and the digest of each image for `linux/amd64` and
`linux/arm64`. The same inputs always give the same bytes. It never contains parameters, file
contents or paths of your computer.

Line endings do not count for text files of local assets, so a checkout on Windows matches a lock
written on Linux.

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

## Templates

`files[].template` in a manifest first replaces `${…}` expressions and then runs
[Handlebars](https://handlebarsjs.com) with the helpers `each`, `if`, `unless`, `json` and `eq`:

```yaml
files:
  - target: /etc/app/users.conf
    template: |
      {{#each params.users}}
      user {{this}}
      {{/each}}
      mode ${params.mode}
```

- An input that does not exist is an error, also inside `{{#if}}`. lamctl renders every template with
  the default parameters when it reads a manifest, so you find out early.
- Values are inserted as they are, without HTML escaping, and are never run as template code.
- Write `\{{` for a literal `{{`.
- Partials, `with`, `lookup` and `log` are not available.

`source` copies a file or folder next to the manifest instead, byte for byte except that Windows line endings
in text files become Unix ones.

## Licences, memory and files for the user

```yaml
spec:
  # Asked for once per user before images are downloaded.
  eula: { id: my-server, url: https://example.com/terms, text: For development only. }
  # lamctl warns when Docker has less memory.
  dockerMemory: 4Gi
  # `lamctl outputs <instance> cert` copies this file out of the container.
  exports:
    cert: { service: main, path: /data/server.crt, description: the certificate }
```

## Generators

A manifest can name a JavaScript module that turns parameters into files:

```yaml
spec:
  generator: ./generator.mjs
  services:
    main:
      files:
        - { target: /etc/app/config.json, generated: config.json }
```

```js
export default function generate({ params, instance, project, ports }) {
  return {
    files: [{ path: "config.json", content: JSON.stringify({ users: params.users }) }],
    env: { APP_USERS: String(params.users.length) }, // optional, for every service
  };
}
```

The module cannot import anything, use promises, or read the clock, and has 100 ms to finish. One that misses the
limit is tried again, with more time if the computer was too busy to run it.

This runs code on your computer, so lamctl only does it for the assets it ships and for those you
approved. Review the files and pass `--allow-generators` to `lamctl install` or `lamctl up`. lamctl remembers
this in `~/.lam/config.yaml`, for you only, and asks again when any file of the asset changes.
`--yes` is not an approval.

## Errors

[Error codes](errors.md) lists every code with its exit code and what to do about it.

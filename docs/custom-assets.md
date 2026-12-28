# Writing assets and sharing them

An asset is one YAML file that describes containers, their parameters, and what an application
needs to connect. The built-in assets use the same format, so `lamctl asset new mine --from redis` is a
good way to see one.

## An asset for one project

```bash
lamctl asset new legacy-crm
lamctl asset validate lam/assets/legacy-crm.lam.yaml
lamctl asset test lam/assets/legacy-crm.lam.yaml
lamctl install ./lam/assets/legacy-crm.lam.yaml
```

Edit the file and run `lamctl up`: lamctl notices the change and replaces the container.
[File formats](files.md) explains the fields. Editors with YAML support complete them, because the
first line of the file names its schema.

### Checks

`lamctl asset test` reads `<name>.test.yaml` next to the manifest. Everything in it is optional.

```yaml
with: { greeting: hi } # parameters during the test
prepare:
  - [sh, -c, "echo Ada > /data/customers"]
checks:
  - name: a customer can be read
    http: { port: http, path: /customers/1, expectStatus: 200 }
  - name: the data is there
    exec: [grep, -q, Ada, /data/customers]
destroy:
  - [rm, /data/customers]
```

Checks are `exec`, `http`, `tcp` or `log`, as under `readiness:`. They run after the start. For an asset
with volumes they run again after a restart, and once more after `destroy` and the restore of a
snapshot. Commands run in the service `main`; a check can name another one with `service:`.

## Assets for a team

Put them into a Git repository:

```text
registry.yaml                   name, description and maintainers (optional)
assets/<name>/asset.lam.yaml
assets/<name>/README.md
```

[`templates/registry`](../templates/registry/README.md) is such a repository to copy, with a GitHub
workflow that validates and tests every asset. Projects then use it by name:

```bash
lamctl registry add team git+ssh://git@github.com/acme/lam-assets.git
lamctl install team/customer-profile@^2
```

- **Versions** are tags such as `customer-profile@2.1.0`. The tagged manifest has to have the same
  `metadata.version`. Assets without tags are taken from the default branch.
- **Access** is that of your own `git`. lamctl never asks for a password; set up a credential helper or an
  SSH key.
- **Names** without a registry, such as `customer-profile`, work as long as only one registry has the
  asset. Built-in assets come first. A registry in `lam.yaml` replaces a global one of the same name.

One asset of a repository can also be installed directly, at a branch, tag or commit:
`git+https://github.com/acme/lam-assets.git#assets/customer-profile@customer-profile@2.1.0`

### npm packages

A package needs a field that names the manifest, and its files:

```json
{
  "name": "@acme/lam-asset-customer-profile",
  "version": "2.1.0",
  "files": ["asset.lam.yaml"],
  "lam": { "manifest": "./asset.lam.yaml" }
}
```

Install it with `npm:@acme/lam-asset-customer-profile@^2`, or add the scope as a registry with
`lamctl registry add acme @acme` and use `acme/customer-profile@^2`. lamctl uses your `npm` with its
`.npmrc`, so company registries work. Scripts of the package never run.

## What is trusted

`lam.lock` records the commit or the package with its checksum, and a checksum of every file. If a tag
is moved or a package replaced, `lamctl install` and `lamctl up` stop with `LAM_E_LOCK_MISMATCH`.
`lamctl update` shows what is different and accepts it.

A manifest cannot run anything on your computer, but an asset may contain a generator: code that
writes configuration files. lamctl runs it only after you have reviewed it and passed
`--allow-generators`, and asks again when any file of the asset changes. Your approval stays on your
computer and never travels with the project.

Installed assets are cached. A project works offline with them, even without its registries.

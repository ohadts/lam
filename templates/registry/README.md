# Team assets

Stand-ins for internal services, for use with [lamctl](https://www.npmjs.com/package/lamctl).
Copy this folder into a repository of your own.

```
registry.yaml                name, description and maintainers
assets/<name>/asset.lam.yaml the asset
assets/<name>/asset.test.yaml what lamctl asset test checks
assets/<name>/README.md      how to use it
```

## Use the assets in a project

```sh
lamctl registry add team git+ssh://git@github.com/acme/lam-assets.git
lamctl search
lamctl install team/hello
```

`lamctl` reads the repository with your own `git`, so whoever can clone it can install from it.

## Add an asset

```sh
lamctl asset new customer-profile
lamctl asset validate assets/customer-profile
lamctl asset test assets/customer-profile
```

The workflow in `.github/workflows/assets.yml` runs the same checks for every pull request.

## Release a version

Set `metadata.version` in the manifest, merge, and tag the commit with the name and version:

```sh
git tag customer-profile@1.2.0
git push origin customer-profile@1.2.0
```

Projects get it with `lamctl update`, within the range they ask for, such as `team/customer-profile@^1`.
Removing or changing parameters or outputs needs a new major version. Never move a tag: projects
that have it locked refuse the changed content. An asset without any tag is taken from the default
branch.

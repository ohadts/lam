# Release checklist

A tag publishes the package. The workflow refuses it when something below is missing, and says what.

## Once, before the first release

- [ ] **The name.** `@lam/cli` can only be published by the owner of the npm organization `lam`. On 2026-12-26
      npm knew that organization, without public packages. If it is not yours, change the scope first
      ([how](#another-name)).
- [ ] Create a token for npm that may publish, and save it as the secret `NPM_TOKEN` of an environment named
      `npm` in the settings of the repository. An environment can also ask for an approval before publishing.
- [ ] Read the licenses of Microsoft's emulators. If you accept them, set the variable `LAM_ACCEPT_EULA` of the
      repository to `azure-service-bus,azure-event-hubs,azure-cosmos`. Without it their tests do not run, and the
      release is refused.
- [ ] Switch on GitHub Pages with "GitHub Actions" as the source, for the documentation.

## Every release

1. `pnpm changeset` describes each change while you work. `pnpm changeset version` raises the version and writes
   the changelog. Set `CORE_VERSION` in `packages/core/src/index.ts` to the same version, then run
   `pnpm generate` and `pnpm verify`.
2. If the content of a built-in asset changed, raise its `metadata.version`. The index keeps every version that
   was ever released; the workflow compares it with the package on npm.
3. Push to `main` and wait for all jobs, including the tests with Docker.
4. Start the workflow **Release** by hand. It builds the package, tries out the publication and shows the digest of
   the content (`sha256:…`) in its summary. Download the artifact `package`.
5. Do the [smoke runs](../SMOKE.md) with that file on all four environments. Record them in
   `docs/smoke-results/<version>.md`; copy the digest into `tarball`.
6. In `PROGRESS.md`, tick `AC-12.6` and set the stages to `done` when nothing waits for a person any more.
7. Commit. Nothing in these files is part of the package, so its digest stays the same.
8. `git tag v<version>` and push the tag. The workflow runs all tests again, asks the gate, publishes with
   provenance and creates the release on GitHub.
9. Install the published version once: `npm install --global @lam/cli@<version>`, then `lam --version`.

To ask the gate on your own computer:

```sh
pnpm release:package release
pnpm test:unit --reporter=json --outputFile=reports/unit.json
pnpm test:integration --reporter=json --outputFile=reports/integration.json
pnpm test:e2e --reporter=json --outputFile=reports/e2e.json
pnpm release:gate --tag v1.0.0 --package release/lam-cli-1.0.0.tgz --reports reports
```

## Another name

Replace the scope in `NPM_SCOPE` (`packages/core/src/index.ts`), in `SCOPE` (`eslint.config.mjs`), in the names and
dependencies of every `package.json`, in the imports and in the documentation: `git grep -l "@lam/"` lists the files.
Then run `pnpm install`, `pnpm generate` and `pnpm verify`. On 2026-12-26 the unscoped name
`local-assets-manager` and the scopes `@lam-cli` and `@lam-dev` were unused.

## If something goes wrong

A version on npm cannot be replaced. Publish the next one, and mark the broken one with
`npm deprecate @lam/cli@<version> "<reason>"`.

# Release checklist

A tag publishes the package. The workflow refuses it when something below is missing, and says what.

## Once, before the first release

- [ ] **The name.** `lamctl` needs no organization, but npm gives a name to whoever publishes it first. On
      2026-12-26 it was free. Look again with `npm view lamctl`, which must answer with "404 Not Found".
- [ ] Create a token on npmjs.com: your picture, **Access Tokens**, **Generate New Token**. Tick "Bypass
      two-factor authentication", choose "Read and write (publish and stage)" and "All Packages" (the package does
      not exist yet, so it cannot be selected), and a short expiration. Save it as the secret `NPM_TOKEN` of an
      environment named `npm` in the settings of the repository. An environment can also ask for an approval
      before publishing.
- [ ] npm plans to end publishing with such tokens on 2027-02-28. After the first release, set up
      [trusted publishing](https://docs.npmjs.com/trusted-publishers/) in the settings of the package and in
      `release.yml`, which needs npm 11.5.1 or later there. Then delete the token and the secret.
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
9. Install the published version once: `npm install --global lamctl@<version>`, then `lamctl --version`.

To ask the gate on your own computer:

```sh
pnpm release:package release
pnpm test:unit --reporter=json --outputFile=reports/unit.json
pnpm test:integration --reporter=json --outputFile=reports/integration.json
pnpm test:e2e --reporter=json --outputFile=reports/e2e.json
pnpm release:gate --tag v1.0.0 --package release/lamctl-1.0.0.tgz --reports reports
```

## If something goes wrong

A version on npm cannot be replaced. Publish the next one, and mark the broken one with
`npm deprecate lamctl@<version> "<reason>"`.

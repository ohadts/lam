# Release checklist

A tag publishes the package. The workflow refuses it when something below is missing, and says what.

## Once

- [x] **The name.** `lamctl` belongs to this project on npm since 1.0.0 (2026-12-29), which was published with a
      token. Later versions use [trusted publishing](https://docs.npmjs.com/trusted-publishers/): npm recognizes the
      workflow, and no token is needed.
- [ ] Delete the token of the first release on npmjs.com, and the secret `NPM_TOKEN` of the environment `npm` on
      GitHub. Keep the environment itself. It can also ask for an approval before publishing.
- [ ] **Right before the next release**, set up the [trusted publisher](#the-trusted-publisher). It expires when
      nothing is published with it within two days.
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
8. For the first release with trusted publishing, set up the [trusted publisher](#the-trusted-publisher) now.
9. `git tag v<version>` and push the tag. The workflow runs all tests again, asks the gate, publishes with
   provenance and creates the release on GitHub.
10. Install the published version once: `npm install --global lamctl@<version>`, then `lamctl --version`.

To ask the gate on your own computer:

```sh
pnpm release:package release
pnpm test:unit --reporter=json --outputFile=reports/unit.json
pnpm test:integration --reporter=json --outputFile=reports/integration.json
pnpm test:e2e --reporter=json --outputFile=reports/e2e.json
pnpm release:gate --tag v1.0.0 --package release/lamctl-1.0.0.tgz --reports reports
```

## The trusted publisher

On npmjs.com, open the package `lamctl`, **Settings**, **Trusted Publisher**, and choose **GitHub Actions**:

| Field                | Value                    |
| -------------------- | ------------------------ |
| Organization or user | `ohadts`                 |
| Repository           | `lam`                    |
| Workflow filename    | `release.yml`            |
| Environment name     | `npm`                    |
| Allowed actions      | also allow `npm publish` |

npm does not check these values when you save them; a mistake only shows when the workflow publishes. Upper and
lower case matter. A publisher cannot be changed, only deleted and created again.

The first publication must succeed within two days, or the publisher expires. After it did, open **Settings**,
**Publishing access**, and choose "Require two-factor authentication and disallow tokens".

## If something goes wrong

If npm answers the publication with `ENEEDAUTH` or "Unable to authenticate", nothing was published. Compare the
[trusted publisher](#the-trusted-publisher) with the table, or create it again if it expired. Then run the failed
job of the workflow again.

A version on npm cannot be replaced. Publish the next one, and mark the broken one with
`npm deprecate lamctl@<version> "<reason>"`.

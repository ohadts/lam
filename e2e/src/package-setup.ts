import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
// By path: vitest loads this file without the "lam-source" condition, so in a fresh checkout,
// where nothing is built yet, the name of the package leads nowhere.
import { resolveDockerAvailability } from "../../packages/testkit/src/docker.js";
import { packCli } from "../../scripts/release/package.js";

/** Two projects of vitest use this file in the same process. */
const shared = globalThis as { lamPackage?: Promise<string> };

/** Build and pack the CLI once per run: two builds at the same time would disturb each other. */
export default async function setup(
  project: TestProject,
): Promise<(() => Promise<void>) | undefined> {
  if (!(await resolveDockerAvailability(process.env.LAM_TEST_DOCKER))) {
    project.provide("lamPackage", "");
    return undefined;
  }
  if (shared.lamPackage) {
    project.provide("lamPackage", await shared.lamPackage);
    return undefined;
  }
  const folder = await mkdtemp(join(tmpdir(), "lam-package-"));
  shared.lamPackage = packCli(folder);
  project.provide("lamPackage", await shared.lamPackage);
  return () => rm(folder, { recursive: true, force: true });
}

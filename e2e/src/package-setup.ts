import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { resolveDockerAvailability } from "@lam/testkit";
import { packCli } from "../../scripts/release/package.js";

/** Build and pack the CLI once per run: two builds at the same time would disturb each other. */
export default async function setup(
  project: TestProject,
): Promise<(() => Promise<void>) | undefined> {
  if (!(await resolveDockerAvailability(process.env.LAM_TEST_DOCKER))) {
    project.provide("lamPackage", "");
    return undefined;
  }
  const folder = await mkdtemp(join(tmpdir(), "lam-package-"));
  project.provide("lamPackage", await packCli(folder));
  return () => rm(folder, { recursive: true, force: true });
}

import type { TestProject } from "vitest/node";
import { DOCKER_SKIP_MESSAGE, resolveDockerAvailability } from "./docker.js";

declare module "vitest" {
  export interface ProvidedContext {
    dockerAvailable: boolean;
    /** The packed CLI, from e2e/src/package-setup.ts. Empty without Docker. */
    lamPackage: string;
  }
}

/** Vitest global setup: probe Docker once per run and tell every test file the result. */
export default async function setup(project: TestProject): Promise<void> {
  const available = await resolveDockerAvailability(process.env.LAM_TEST_DOCKER);
  project.provide("dockerAvailable", available);
  if (!available) {
    const line = "=".repeat(72);
    console.log(
      `\n${line}\n  ${DOCKER_SKIP_MESSAGE}\n  Every @docker suite is skipped.\n${line}\n`,
    );
  }
}

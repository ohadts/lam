import { describe, inject } from "vitest";
import type {} from "./docker-global-setup.js";
import { DOCKER_SKIP_MESSAGE } from "./docker.js";

/**
 * `describe` for suites that need Docker. The suite is tagged `@docker` (select with
 * `vitest -t @docker`) and skipped when no daemon is available. Put these suites in
 * `*.integration.test.ts`, `*.timed.test.ts` or `*.smoke.test.ts`, whose vitest projects probe Docker first.
 */
export function describeDocker(name: string, suite: () => void): void {
  const available = inject("dockerAvailable") as boolean | undefined;
  if (available === undefined) {
    throw new Error(
      `describeDocker("${name}") must be in a *.integration.test.ts, *.timed.test.ts or *.smoke.test.ts file`,
    );
  }
  if (available) describe(`${name} @docker`, suite);
  else describe.skip(`${name} @docker [${DOCKER_SKIP_MESSAGE}]`, suite);
}

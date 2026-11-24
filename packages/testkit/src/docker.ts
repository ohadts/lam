import { spawnSync } from "node:child_process";
import { describe } from "vitest";

export const DOCKER_SKIP_BANNER = "SKIPPED: Docker not available";

let cached: boolean | undefined;

/** True when `docker info` succeeds. Cached per process. */
export function dockerAvailable(): boolean {
  cached ??= spawnSync("docker", ["info"], { stdio: "ignore", timeout: 15_000 }).status === 0;
  return cached;
}

/** `describe` for `@docker` suites: skipped (with a banner) when Docker is unavailable. */
export function describeDocker(name: string, fn: () => void): void {
  if (!dockerAvailable()) {
    console.warn(`${DOCKER_SKIP_BANNER} — ${name}`);
  }
  describe.skipIf(!dockerAvailable())(`@docker ${name}`, fn);
}

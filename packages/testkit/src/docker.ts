import { execa } from "execa";

export const DOCKER_SKIP_MESSAGE = "SKIPPED: Docker not available";

/** True when a Docker daemon that runs Linux containers answers `docker info`. */
export async function probeDocker(): Promise<boolean> {
  const result = await execa("docker", ["info", "--format", "{{.OSType}}"], {
    reject: false,
    timeout: 20_000,
  });
  return result.exitCode === 0 && result.stdout.trim() === "linux";
}

/**
 * Decide whether Docker suites run. `LAM_TEST_DOCKER` overrides the default probing:
 * `off` always skips, `required` fails when Docker is missing (used in CI, so that a broken
 * runner cannot turn into a green build with every suite skipped).
 */
export async function resolveDockerAvailability(
  mode: string | undefined,
  probe: () => Promise<boolean> = probeDocker,
): Promise<boolean> {
  if (mode === "off") return false;
  const available = await probe();
  if (!available && mode === "required") {
    throw new Error("LAM_TEST_DOCKER=required, but `docker info` found no Linux Docker daemon");
  }
  return available;
}

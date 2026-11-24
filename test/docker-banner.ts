import { DOCKER_SKIP_BANNER, dockerAvailable } from "@lam/testkit";

/** Global setup for the integration project: print a loud banner when Docker is absent. */
export default function setup(): void {
  if (!dockerAvailable()) {
    const line = "=".repeat(60);
    process.stdout.write(
      `\n${line}\n${DOCKER_SKIP_BANNER} — all @docker suites skipped\n${line}\n\n`,
    );
  }
}

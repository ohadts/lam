import { expect, it } from "vitest";
import { DOCKER_SKIP_BANNER, dockerAvailable } from "./docker";

it("detects docker as a boolean and exposes the skip banner", () => {
  expect(typeof dockerAvailable()).toBe("boolean");
  expect(DOCKER_SKIP_BANNER).toBe("SKIPPED: Docker not available");
});

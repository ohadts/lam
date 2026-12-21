import { expect, it } from "vitest";
import { RUNTIME_ID } from "./index.js";

it("uses the runtime id documented in specs/03 §4", () => {
  expect(RUNTIME_ID).toBe("docker-compose");
});

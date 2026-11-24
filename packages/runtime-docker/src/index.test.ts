import { expect, it } from "vitest";
import { RUNTIME_ID } from "./index";

it("has the docker-compose runtime id", () => {
  expect(RUNTIME_ID).toBe("docker-compose");
});

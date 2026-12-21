import { expect, it, vi } from "vitest";
import { resolveDockerAvailability } from "./docker.js";

const present = () => Promise.resolve(true);
const absent = () => Promise.resolve(false);

it("follows the probe by default", async () => {
  expect(await resolveDockerAvailability(undefined, present)).toBe(true);
  expect(await resolveDockerAvailability(undefined, absent)).toBe(false);
});

it("never probes when switched off", async () => {
  const probe = vi.fn(present);
  expect(await resolveDockerAvailability("off", probe)).toBe(false);
  expect(probe).not.toHaveBeenCalled();
});

it("fails instead of skipping when Docker is required", async () => {
  expect(await resolveDockerAvailability("required", present)).toBe(true);
  await expect(resolveDockerAvailability("required", absent)).rejects.toThrow(/LAM_TEST_DOCKER/);
});

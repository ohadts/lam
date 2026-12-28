import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { expect, it } from "vitest";

describeDocker("docker environment", () => {
  it("has the compose v2 plugin", async () => {
    const { stdout } = await execa("docker", ["compose", "version", "--short"]);
    expect(stdout).toMatch(/^v?([2-9]|\d{2,})\./);
  });
});

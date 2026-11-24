import { execa } from "execa";
import { expect, it } from "vitest";
import { describeDocker } from "@lam/testkit";

describeDocker("docker daemon", () => {
  it("answers docker info", async () => {
    const { stdout } = await execa("docker", ["info", "--format", "{{.ServerVersion}}"]);
    expect(stdout.trim()).not.toBe("");
  });
});

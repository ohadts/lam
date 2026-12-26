import { randomBytes } from "node:crypto";
import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { afterAll, beforeAll, expect, inject, it } from "vitest";

const name = `lam-test-start-time-${randomBytes(4).toString("hex")}`;

describeDocker("the installed CLI", () => {
  const run = async (script: string) => execa("docker", ["exec", name, "sh", "-ec", script]);
  let installed: string;

  beforeAll(async () => {
    await execa("docker", [
      ...["run", "--detach", "--rm", "--name", name, "--label", "dev.lam.test=true"],
      ...["node:20-slim", "sleep", "900"],
    ]);
    await execa("docker", ["cp", inject("lamPackage"), `${name}:/lamctl.tgz`]);
    await run("npm install --global --no-audit --no-fund /lamctl.tgz");
    installed = `${(await run("npm root --global")).stdout}/lamctl`;
  });
  afterAll(() => execa("docker", ["rm", "--force", name], { reject: false }));

  it("AC-12.3: is small and starts quickly", async () => {
    // Everything npm installed for it, with its dependencies.
    const { stdout } = await run(`du -sb ${installed} | cut -f1`);
    const megabytes = Number(stdout) / 1024 ** 2;
    const script = `const { spawnSync } = require("child_process"); const times = [];
      for (let i = 0; i < 9; i++) { const start = performance.now();
        spawnSync("lamctl", ["--version"]); times.push(performance.now() - start); }
      console.log(times.map(Math.round).join(" "))`;
    const times = (await run(`node -e '${script}'`)).stdout.split(" ").map(Number);
    const median = [...times].sort((a, b) => a - b)[4]!;
    console.info(
      `installed: ${megabytes.toFixed(1)} MB, lamctl --version: ${median} ms (${times.join(", ")})`,
    );
    expect(megabytes).toBeLessThan(15);
    expect(median).toBeLessThan(300);
  });
});

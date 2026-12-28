import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { NestedDocker, buildNestedDocker } from "./dind.test-support.js";
import { dockerProject } from "./docker-sandbox.test-support.js";

const PROJECT = `assets:
  db: { use: postgres@16 }
  cache: { use: redis }
`;

describeDocker("an up without changes", () => {
  let machine: NestedDocker;

  beforeAll(async () => {
    await buildNestedDocker();
    machine = await NestedDocker.start("up-again", { store: "containerd" });
    await machine.install(inject("lamPackage"));
    await machine.write("lam.yaml", `lamVersion: 1\nname: again\n${PROJECT}`);
  }, 300_000);

  afterAll(() => machine?.remove());

  it("AC-03.5: takes less than a second on Linux, as a user runs it", async () => {
    await machine.run("lamctl up");
    const { stdout, stderr } = await machine.run("time -p lamctl up");
    expect(stdout).toContain("already running");
    const seconds = Number(/^real (.*)$/m.exec(stderr)?.[1]);
    console.info(`lamctl up without changes: ${seconds} s`);
    expect(seconds).toBeLessThan(1);
  });

  it("AC-03.5: is fast with the Docker of this computer", async () => {
    const box = await dockerProject(PROJECT);
    await box.ok("up");
    const started = performance.now();
    await box.ok("up");
    const elapsed = performance.now() - started;
    console.info(`up without changes on this computer: ${Math.round(elapsed)} ms`);
    // The limit applies to the reference Linux runner. Docker's CLI is slower elsewhere.
    expect(elapsed).toBeLessThan(process.platform === "linux" ? 1_000 : 4_000);
    await box.ok("down", "--volumes", "-y");
  });
});

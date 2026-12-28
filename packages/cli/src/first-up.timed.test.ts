import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { NestedDocker, buildNestedDocker } from "./dind.test-support.js";
import { repo } from "./postgres.test-support.js";

/** Service Bus takes part once a person has accepted its license (ADR-157). */
const accepted = process.env.LAM_ACCEPT_EULA ?? "";
const hasBus = accepted.split(",").includes("azure-service-bus");

describeDocker("the first start of the example", () => {
  let machine: NestedDocker;

  beforeAll(async () => {
    await buildNestedDocker();
    const env = { LAM_ACCEPT_EULA: accepted };
    machine = await NestedDocker.start("first-up", { store: "containerd", env });
    await machine.install(inject("lamPackage"));
    const yaml = await readFile(join(repo, "examples", "lam.yaml"), "utf8");
    const disabled = "use: azure-service-bus\n    enabled: false";
    await machine.write(
      "lam.yaml",
      hasBus ? yaml : yaml.replace("use: azure-service-bus", disabled),
    );
    await machine.copyIn(join(repo, "examples", "lam"), "/work/lam");
    await machine.root("chown -R dev /work");
    await machine.run("lamctl pull");
  }, 600_000);

  afterAll(() => machine?.remove());

  it("AC-11.8: with cached images, takes less than a minute", { timeout: 300_000 }, async () => {
    const { stderr } = await machine.run("time -p lamctl up");
    const seconds = Number(/^real (.*)$/m.exec(stderr)![1]);
    console.info(
      `first lamctl up with cached images: ${seconds} s, ${hasBus ? "with" : "without"} Service Bus`,
    );
    expect(seconds).toBeLessThan(60);
  });
});

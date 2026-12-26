import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describeDocker } from "@lam/testkit";
import { expect, it } from "vitest";
import { WEB, dockerProject } from "./docker-sandbox.test-support.js";
import type { Sandbox } from "./sandbox.test-support.js";

const repository = (path: string): string =>
  fileURLToPath(new URL(`../../../${path}`, import.meta.url));

const stepsOf = async (box: Sandbox, path: string): Promise<string[]> => {
  const { stdout } = await box.ok("asset", "test", path, "--json");
  return (JSON.parse(stdout) as { steps: string[] }).steps;
};

/** Containers, networks and volumes of temporary test projects. */
async function leftovers(box: Sandbox): Promise<string[]> {
  const runtime = box.services.runtime!({ imageCacheDir: join(box.root, "images") });
  const { services, networks, volumes } = await runtime.observe();
  return [...services, ...networks, ...volumes]
    .map(({ projectPath = "" }) => projectPath)
    .filter((path) => path.includes("lam-asset-test-"));
}

describeDocker("lamctl asset test", () => {
  it("AC-10.8: passes for the asset of the example project", async () => {
    const box = await dockerProject("assets: {}\n");
    const steps = await stepsOf(box, repository("examples/lam/assets/legacy-crm.lam.yaml"));
    expect(steps).toEqual([
      "legacy-crm 0.1.0 starts and becomes ready",
      "its ports answer and its 3 outputs have values",
      "a customer can be read",
      "it is removed without a trace",
    ]);
    expect(await leftovers(box)).toEqual([]);
  });

  it("AC-10.1, AC-10.7: passes for a new asset and the registry template", async () => {
    const box = await dockerProject("assets: {}\n");
    await box.ok("asset", "new", "mine");
    expect(await stepsOf(box, "lam/assets/mine.lam.yaml")).toContain(
      "mine 0.1.0 starts and becomes ready",
    );
    expect(await stepsOf(box, repository("templates/registry/assets/hello"))).toContain(
      "it answers with the greeting",
    );
  });

  it("checks that data survives, and finds data that does not come back", async () => {
    const box = await dockerProject("assets: {}\n");
    await box.write("web.lam.yaml", WEB);
    const checks = (path: string): string =>
      [
        `prepare: [[sh, -c, "echo kept > ${path}"]]`,
        'destroy: [[sh, -c, "rm -f /data/*"]]',
        `checks: [{ name: the file is there, exec: [grep, -q, kept, ${path}] }]`,
      ].join("\n");
    await box.write("web.test.yaml", checks("/data/file"));
    expect(await stepsOf(box, "web.lam.yaml")).toContain("a snapshot can be taken and restored");
    // Outside of the volume it is gone with the container.
    await box.write("web.test.yaml", checks("/tmp/file"));
    const { code, stderr } = await box.lam(["asset", "test", "web.lam.yaml"]);
    expect(stderr).toMatch(/LAM_E_ASSET_TEST_FAILED: the check "the file is there" failed/);
    expect(code).toBe(8);
    expect(await leftovers(box)).toEqual([]);
  });
});

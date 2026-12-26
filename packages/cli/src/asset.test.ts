import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogDir } from "@lam/catalog";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

const TIMEOUT = { timeout: 60_000 };

const simple = (spec = "", service = ""): string => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: thing, version: 1.0.0 }
spec:
${spec}  services:
    main:
      image: example/thing:1
      readiness: { exec: [ready], interval: 10ms }
${service}  outputs: { url: "thing://\${service.main.host}" }
`;

describe("lamctl asset new", () => {
  it("AC-10.1: creates a manifest that lamctl asset validate accepts", async () => {
    const box = await Sandbox.project("assets: {}\n");
    const { stdout } = await box.ok("asset", "new", "foo-bar");
    expect(stdout).toContain("lamctl asset validate ./lam/assets/foo-bar.lam.yaml");
    const text = await box.read("lam/assets/foo-bar.lam.yaml");
    expect(text).toMatch(/^# yaml-language-server: \$schema=/);
    expect(text).toContain("FOO_BAR_URL");
    expect(await box.read("lam/assets/foo-bar.md")).toContain("`greeting`");
    const valid = await box.ok("asset", "validate", "lam/assets/foo-bar.lam.yaml");
    expect(valid.stderr).toBe("");
    expect(valid.stdout).toMatch(/main +nginx:1\.28-alpine +http:80/);
    await box.ok("install", "./lam/assets/foo-bar.lam.yaml");
    const again = await box.lam(["asset", "new", "foo-bar"]);
    expect(again).toMatchObject({ code: 2 });
    expect(await box.read("lam/assets/foo-bar.lam.yaml")).toBe(text);
    expect(await box.lam(["asset", "new", "../x"])).toMatchObject({ code: 2 });
  });

  it("AC-10.1: copies any catalog asset, with the files it needs", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    for (const name of await readdir(catalogDir())) {
      await box.ok("asset", "new", `my-${name}`, "--from", name);
      const path = `lam/assets/my-${name}.lam.yaml`;
      expect(await box.read(path)).toMatch(new RegExp(`name: my-${name}\\n +version: 0\\.1\\.0`));
      await box.ok("asset", "validate", path);
    }
  });

  it("uses the layout of a registry inside of one", async () => {
    const box = await Sandbox.create();
    await box.write("registry.yaml", "name: Team\n");
    await box.ok("asset", "new", "bus", "--from", "rabbitmq");
    await box.ok("asset", "validate", "assets/bus");
    const files = await readdir(join(box.dir, "assets/bus"));
    expect(files).toEqual(
      expect.arrayContaining(["README.md", "asset.lam.yaml", "asset.test.yaml"]),
    );
  });
});

describe("lamctl asset validate", () => {
  it("AC-10.12: accepts every asset of the catalog", TIMEOUT, async () => {
    const box = await Sandbox.create();
    const names = await readdir(catalogDir());
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      const { stdout } = await box.ok("asset", "validate", join(catalogDir(), name), "--json");
      expect(JSON.parse(stdout)).toMatchObject({ name, valid: true });
    }
    // Nothing was looked up or started.
    expect(box.runtime.calls).toEqual([]);
  });

  it("AC-10.7: accepts the sample of the registry template", async () => {
    const box = await Sandbox.create();
    const sample = fileURLToPath(
      new URL("../../../templates/registry/assets/hello", import.meta.url),
    );
    const { stdout, stderr } = await box.ok("asset", "validate", sample);
    expect(stdout).toContain("nginx:1.28-alpine");
    expect(stderr).toBe("");
  });

  it("AC-10.12: runs no code, and says why there is no plan", async () => {
    const box = await Sandbox.create();
    await box.write("a/asset.lam.yaml", simple("  generator: ./generate.mjs\n"));
    await box.write("a/generate.mjs", 'throw new Error("this ran");');
    const { stdout, stderr } = await box.ok("asset", "validate", "a");
    expect(stdout).toContain("Outputs: url");
    expect(stderr).toContain("validating runs no code");
  });

  it("reports every problem with its position", async () => {
    const box = await Sandbox.create();
    const text = simple().replace("exec: [ready]", "tcp: { port: nope }");
    await box.write("a.lam.yaml", text.replace("service.main.host", "service.other.host"));
    const { code, stderr } = await box.lam(["asset", "validate", "a.lam.yaml"]);
    expect(code).toBe(3);
    expect(stderr).toMatch(/a\.lam\.yaml:\d+:\d+: LAM_E_/);
    expect(stderr).toMatch(/nope/);
    expect(stderr).toMatch(/other/);
    await box.write("a.lam.yaml", simple());
    await box.write("a.test.yaml", "checks:\n  - { name: x, exec: [a], http: { port: b } }\n");
    const checks = await box.lam(["asset", "validate", "a.lam.yaml"]);
    expect(checks.stderr).toMatch(/a\.test\.yaml:2:\d+/);
    expect((await box.lam(["asset", "validate", "missing.lam.yaml"])).code).toBe(3);
    expect((await box.lam(["asset", "validate", "a.test.yaml"])).code).toBe(2);
  });
});

describe("lamctl asset test", () => {
  const VOLUME = "      volumes: [{ name: data, path: /data }]\n";

  it("runs all steps and leaves nothing behind", TIMEOUT, async () => {
    const box = await Sandbox.create();
    await box.write("a.lam.yaml", simple("", VOLUME));
    await box.write(
      "a.test.yaml",
      "prepare: [[write]]\ndestroy: [[drop]]\nchecks: [{ name: the data is there, exec: [read] }]\n",
    );
    const before = await box.snapshot();
    const { stdout } = await box.ok("asset", "test", "a.lam.yaml", "--json");
    expect(JSON.parse(stdout)).toMatchObject({ passed: true, name: "thing" });
    expect((JSON.parse(stdout) as { steps: string[] }).steps).toEqual([
      "thing 1.0.0 starts and becomes ready",
      expect.stringContaining("1 outputs"),
      "the data is there",
      "it works with the same data after a restart",
      "a snapshot can be taken and restored",
      "it is removed without a trace",
    ]);
    const { services, volumes, networks } = await box.runtime.observe();
    expect([services, volumes, networks]).toEqual([[], [], []]);
    // Images may be remembered, but no project and no approval.
    const added = Object.keys(await box.snapshot()).filter((path) => !(path in before));
    expect(added.filter((path) => !/^home.cache/.test(path))).toEqual([]);
  });

  it("asks for approval before it runs a generator", async () => {
    const box = await Sandbox.create();
    await box.write("a.lam.yaml", simple("  generator: ./generate.mjs\n"));
    await box.write("generate.mjs", "export default () => ({ files: [], env: {} });\n");
    const { stderr } = await box.lam(["asset", "test", "a.lam.yaml"]);
    expect(stderr).toContain("LAM_E_GENERATOR_UNTRUSTED");
    await box.ok("asset", "test", "a.lam.yaml", "--allow-generators");
  });
});

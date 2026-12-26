import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

const asset = (name: string): string => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: 1.0.0 }
spec:
  services:
    main:
      image: example/${name}:1
      ports: [{ name: http, container: 80 }]
      readiness: { exec: [ready], interval: 10ms }
  outputs: { url: "http://\${service.main.host}:\${service.main.ports.http}" }
  env: { common: { "\${instance.envName}_URL": "\${outputs.url}" } }
`;
const PROFILES = `assets:
  a: { use: ./a.lam.yaml }
  b: { use: ./b.lam.yaml }
  c: { use: ./c.lam.yaml }
profiles: { default: [a, b], minimal: [a], other: [c] }
env: { outputs: [{ format: dotenv, path: .env.lam }] }
`;

async function project(): Promise<Sandbox> {
  const box = await Sandbox.project(PROFILES);
  for (const name of ["a", "b", "c"]) await box.write(`${name}.lam.yaml`, asset(name));
  await box.ok("install");
  return box;
}
const running = (box: Sandbox): string[] => [...box.runtime.containers.keys()].sort();
const variables = async (box: Sandbox): Promise<string[]> =>
  [...(await box.read(".env.lam")).matchAll(/^(\w+)=/gm)].map(([, name]) => name!);
/** Services with their planned action. */
async function changes(box: Sandbox, ...args: string[]): Promise<Record<string, string>> {
  const { changes } = JSON.parse((await box.ok(...args, "--json")).stdout) as {
    changes: { services: { service: string; action: string }[] };
  };
  return Object.fromEntries(changes.services.map(({ service, action }) => [service, action]));
}

describe("profiles", () => {
  it("AC-11.3: up --profile starts only the instances of the profile", async () => {
    const box = await project();
    await box.ok("up", "--profile", "minimal");
    expect(box.runtime.calls.filter((call) => call.startsWith("create"))).toEqual([
      "create a/main",
    ]);
    expect(await variables(box)).toEqual(["A_URL"]);
  });

  it("AC-11.10: the default profile applies when none is named, in all commands", async () => {
    const box = await project();
    const both = { "a/main": "create", "b/main": "create" };
    expect(await changes(box, "diff")).toEqual(both);
    expect(await changes(box, "up", "--dry-run")).toEqual(both);
    expect(await changes(box, "diff", "--profile", "minimal")).toEqual({ "a/main": "create" });
    expect(await changes(box, "up", "--dry-run", "--profile", "other")).toEqual({
      "c/main": "create",
    });
    await box.ok("up");
    expect(await variables(box)).toEqual(["A_URL", "B_URL"]);
    expect((await box.ok("env")).stdout).toMatch(/A_URL=.*\nB_URL=/);
    expect((await box.ok("env", "--profile", "minimal")).stdout).not.toContain("B_URL");
  });

  it("AC-11.10: another profile leaves unrelated services alone", async () => {
    const box = await project();
    await box.ok("up");
    const a = box.runtime.get("a/main").containerId;
    const b = box.runtime.get("b/main").containerId;
    box.runtime.calls.length = 0;
    await box.ok("up", "--profile", "other");
    expect(running(box)).toHaveLength(3);
    expect(box.runtime.get("a/main").containerId).toBe(a);
    expect(box.runtime.get("b/main").containerId).toBe(b);
    expect(box.runtime.calls.filter((call) => /^(stop|remove|create) /.test(call))).toEqual([
      "create c/main",
    ]);
    // The files belong to the chosen profile (specs/03 §5).
    expect(await variables(box)).toEqual(["C_URL"]);
    await box.ok("down", "--profile", "other");
    expect(box.runtime.get("a/main").containerId).toBe(a);
    expect(running(box)).toHaveLength(2);
    await box.ok("down", "--profile", "minimal");
    expect(box.runtime.get("b/main").containerId).toBe(b);
    expect(running(box)).toHaveLength(1);
  });

  it("names the profiles that exist", async () => {
    const box = await project();
    const { code, stderr } = await box.lam(["up", "--profile", "minimla"]);
    expect(code).toBe(2);
    expect(stderr).toContain("did you mean `minimal`?");
  });
});

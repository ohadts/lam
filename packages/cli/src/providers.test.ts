import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type LockFile, parseMachineFile } from "@lam/core";
import { ListOutputSchema } from "@lam/testkit";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

interface Options {
  /** YAML of `requires`. */
  requires?: string;
  env?: string;
  token?: string;
}

const asset = (name: string, { requires = "[]", env = "{}", token = "" }: Options = {}) =>
  `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: 1.0.0 }
spec:
  parameters:
    size: { type: integer, default: 1 }
    token: { type: string, default: "${token || `${name}-secret`}", secret: true }
  requires: ${requires}
  services:
    main:
      image: example/${name}:1
      env: ${env}
      volumes: [{ name: data, path: /data }]
      ports: [{ name: http, container: 80 }]
      readiness: { exec: [ready], interval: 10ms, timeout: 1s, retries: 2 }
  outputs:
    url: "http://\${params.token}@\${service.main.host}:\${service.main.ports.http}/\${params.size}"
  env: { common: { ${name.toUpperCase()}_URL: "\${outputs.url}" } }
  data: { compatibility: any }
`;

const STORE = asset("store");
const BUS = asset("bus", {
  requires: "[{ as: storage, asset: store, autoInstall: true }]",
  env: '{ STORE_URL: "${requires.storage.outputs.url}", STORE_HOST: "${requires.storage.service.main.host}:${requires.storage.service.main.ports.http}" }',
});
/** Needs a store, but does not bring its own. */
const APP = asset("app", {
  requires: "[{ as: files, asset: store }]",
  env: '{ STORE_URL: "${requires.files.outputs.url}" }',
});
const SOLO = asset("solo");
/** Needs a bus, which needs a store. */
const TOP = asset("top", { requires: "[{ as: bus, asset: bus, autoInstall: true }]" });

/** A project whose catalog consists of the assets above. */
async function project(assets: string, more: Record<string, string> = {}): Promise<Sandbox> {
  const box = await Sandbox.project(`assets: { ${assets} }\n`);
  const catalogDir = join(box.root, "catalog");
  const all = { store: STORE, bus: BUS, app: APP, solo: SOLO, top: TOP, ...more };
  for (const [name, text] of Object.entries(all)) {
    await mkdir(join(catalogDir, name), { recursive: true });
    await writeFile(join(catalogDir, name, "asset.lam.yaml"), text);
  }
  box.services = { catalogDir };
  return box;
}

const setAssets = (box: Sandbox, assets: string) =>
  box.write("lam.yaml", `lamVersion: 1\nname: shop\nassets: { ${assets} }\n`);

const running = (box: Sandbox): string[] =>
  [...box.runtime.containers.values()]
    .filter(({ status }) => status === "running")
    .map(({ key }) => key.replace("/main", ""))
    .sort();

const idOf = (box: Sandbox, name: string) => box.runtime.get(`${name}/main`).containerId;

/** Containers created, stopped and removed since the last look. */
const takeCalls = (box: Sandbox): string[] =>
  box.runtime.calls
    .splice(0)
    .filter((call) => /^(create|start|stop|remove) /.test(call))
    .map((call) => call.replaceAll("/main", ""));

const readLock = async (box: Sandbox): Promise<LockFile> =>
  parseMachineFile("lock", await box.read("lam.lock"), "lam.lock").model!;

describe("AC-05.9: requirements", () => {
  it("shares the named provider between two consumers, and keeps it when one leaves", async () => {
    const box = await project(
      "shared: { use: store }, other: { use: store }, one: { use: bus, with: { _requires: { storage: shared } } }, two: { use: app, with: { _requires: { files: shared } } }",
    );
    await box.write("lam.yaml", `${await box.read("lam.yaml")}env: { include: [one, two] }\n`);
    await box.ok("up");
    expect(running(box)).toEqual(["one", "other", "shared", "two"]);
    const { plan } = box.runtime.prepared!;
    for (const name of ["one", "two"]) {
      const { env } = plan.instances.find((instance) => instance.name === name)!.services[0]!;
      expect(env.STORE_URL!.value).toBe("http://store-secret@shared-main:80/1");
    }
    const id = idOf(box, "shared");
    await box.ok("uninstall", "one");
    expect(running(box)).toEqual(["other", "shared", "two"]);
    await box.ok("up");
    expect(idOf(box, "shared")).toBe(id);
    await box.ok("uninstall", "two");
    expect(running(box)).toEqual(["other", "shared"]);
  });

  it("uses the only enabled provider without being told", async () => {
    const box = await project("b: { use: bus }, shared: { use: store }, a: { use: app }");
    await box.ok("up");
    expect(running(box)).toEqual(["a", "b", "shared"]);
  });

  it.each([
    ["disabled", "s: { use: store, enabled: false }, a: { use: app }", /`s` is disabled/],
    [
      "disabled by name",
      "s: { use: store, enabled: false }, a: { use: app, with: { _requires: { files: s } } }",
      /`s` is disabled/,
    ],
    ["ambiguous", "s: { use: store }, t: { use: store }, a: { use: app }", /s, t could provide it/],
    ["missing", "a: { use: app }", /`a` requires store\n.*lamctl install store/s],
    [
      "incompatible",
      "s: { use: solo }, a: { use: app, with: { _requires: { files: s } } }",
      /`s` is solo/,
    ],
  ])("rejects a requirement that is %s", async (_, assets, message) => {
    const box = await project(assets);
    const { code, stderr } = await box.lam(["up"]);
    expect(code).toBe(3);
    expect(stderr).toContain("LAM_E_REQUIREMENT_UNMET");
    expect(stderr).toMatch(message);
    expect(running(box)).toEqual([]);
  });

  it("rejects a provider that lacks what the consumer uses", async () => {
    const box = await project("s: { use: store }, a: { use: app }", {
      store: STORE.replace(/ {2}outputs:\n.*\n.*\n/, ""),
    });
    expect((await box.lam(["up"])).stderr).toMatch(/the output url, which `s` does not have/);
  });

  it("rejects circles between instances and between assets", async () => {
    const ring = (name: string, next: string) =>
      asset(name, { requires: `[{ as: next, asset: ${next}, autoInstall: true }]` });
    const box = await project("a: { use: left }, b: { use: right }", {
      left: ring("left", "right"),
      right: ring("right", "left"),
      outer: ring("outer", "left"),
    });
    const instances = await box.lam(["up"]);
    expect(instances.code).toBe(3);
    expect(instances.stderr).toContain("LAM_E_DEPENDENCY_CYCLE");
    expect(instances.stderr).toContain("a → b → a");
    await setAssets(box, "a: { use: outer }");
    expect((await box.lam(["up"])).stderr).toContain("outer → left → right → left");
  });

  it("checks requirements of disabled instances only once they are enabled", async () => {
    const box = await project("a: { use: app, enabled: false }, solo: { use: solo }");
    await box.ok("up");
    expect(running(box)).toEqual(["solo"]);
  });

  it("rejects private instances whose name is taken or too long", async () => {
    const box = await project("b: { use: bus }, b-storage: { use: solo }");
    expect((await box.lam(["up"])).stderr).toContain("`b-storage`, but that name is taken");
    await setAssets(box, "a-very-long-name-for-one-bus: { use: bus }");
    expect((await box.lam(["up"])).stderr).toContain("LAM_E_NAME_INVALID");
  });
});

describe("AC-05.10: ownership", () => {
  it("starts prerequisites of a scoped consumer, transitively and in order", async () => {
    const box = await project("t: { use: top }, solo: { use: solo }");
    await box.ok("up", "t");
    expect(takeCalls(box)).toEqual(["create t-bus-storage", "create t-bus", "create t"]);
    const { instances } = ListOutputSchema.parse(
      JSON.parse((await box.ok("list", "--json")).stdout),
    );
    expect(instances.map(({ name, managedBy, state }) => [name, managedBy, state])).toEqual([
      ["t", null, "running"],
      ["t-bus", "t", "running"],
      ["t-bus-storage", "t-bus", "running"],
      ["solo", null, "stopped"],
    ]);
    expect((await box.ok("list")).stdout).toContain("t-bus-storage (managed by t-bus)");
    expect((await readLock(box)).assets["t-bus-storage"]).toMatchObject({ managedBy: "t-bus" });
    await box.ok("install", "--frozen-lockfile");
  });

  it("adds the providers of a profile", async () => {
    const box = await project("b: { use: app }, s: { use: store }, solo: { use: solo }");
    await box.write("lam.yaml", `${await box.read("lam.yaml")}profiles: { min: [b] }\n`);
    await box.ok("--profile", "min", "up");
    expect(running(box)).toEqual(["b", "s"]);
    expect((await box.ok("--profile", "min", "env")).stdout).toMatch(/APP_URL.*\nSTORE_URL/);
  });

  it("refuses to stop or uninstall a provider in use", async () => {
    const box = await project("s: { use: store }, a: { use: app }, b: { use: bus }");
    await box.ok("up");
    const stop = await box.lam(["down", "s"]);
    expect(stop.code).toBe(7);
    expect(stop.stderr).toContain("LAM_E_PROVIDER_IN_USE");
    expect(stop.stderr).toContain("cannot stop s: a, b uses it");
    expect(stop.stderr).toContain("lamctl down s a b");
    expect((await box.lam(["uninstall", "s"])).stderr).toContain("cannot remove s: a, b uses it");
    expect(running(box)).toEqual(["a", "b", "s"]);
    // Consumers that do not run any more still need it to be there.
    await box.ok("down");
    expect((await box.lam(["uninstall", "s"])).code).toBe(7);
    await box.ok("up", "a", "b");
    await box.ok("down", "a", "b", "s");
    expect(running(box)).toEqual([]);
    await box.ok("uninstall", "a", "b", "s");
  });

  it("removes private instances with their owner, and nothing else", async () => {
    const box = await project("t: { use: top }, b: { use: feed }", {
      feed: BUS.replace("name: bus", "name: feed"),
    });
    await box.write("lam.yaml", `${await box.read("lam.yaml")}env: { include: [t] }\n`);
    await box.ok("up");
    expect(running(box)).toEqual(["b", "b-storage", "t", "t-bus", "t-bus-storage"]);
    expect((await box.lam(["down", "t-bus-storage"])).stderr).toContain("LAM_E_PROVIDER_IN_USE");
    takeCalls(box);
    await box.ok("down", "t");
    expect(takeCalls(box).filter((call) => call.startsWith("stop"))).toEqual([
      "stop t",
      "stop t-bus",
      "stop t-bus-storage",
    ]);
    expect(running(box)).toEqual(["b", "b-storage"]);
    await box.ok("uninstall", "b");
    expect(running(box)).toEqual([]);
    expect(Object.keys((await readLock(box)).assets)).toEqual(["t", "t-bus", "t-bus-storage"]);
    // The data stays until someone asks for its removal.
    expect([...box.runtime.volumes.values()].map(({ key }) => key)).toContain("b-storage/data");
  });

  it("keeps private instances out of the variables of the application", async () => {
    const box = await project("b: { use: bus }");
    await box.ok("up");
    const { stdout } = await box.ok("env");
    expect(stdout).toContain("BUS_URL=");
    expect(stdout).not.toContain("STORE_URL=");
    expect((await box.ok("outputs", "b-storage", "url", "--show-secrets")).stdout).toContain(
      "http://store-secret@127.0.0.1",
    );
  });

  it("leaves private instances alone in clean", async () => {
    const box = await project("b: { use: bus }");
    await box.ok("up");
    await box.ok("clean", "--yes");
    expect(running(box)).toEqual(["b", "b-storage"]);
  });
});

describe("AC-05.14: providers that are replaced", () => {
  const PROJECT = "s: { use: store }, a: { use: app }, solo: { use: solo }";

  it("restart stops consumers first and starts them last, keeping data", async () => {
    const box = await project(PROJECT);
    await box.ok("up");
    const solo = idOf(box, "solo");
    const volumes = [...box.runtime.volumes.keys()];
    takeCalls(box);
    const { stderr } = await box.ok("restart", "s");
    expect(takeCalls(box)).toEqual([
      "stop a",
      "remove a",
      "stop s",
      "remove s",
      "create s",
      "create a",
    ]);
    const lines = stderr.split("\n");
    const named = lines.findIndex((line) => line.includes("also restarting a"));
    expect(named).toBeGreaterThanOrEqual(0);
    expect(named).toBeLessThan(lines.findIndex((line) => line.includes("stopping")));
    expect(idOf(box, "solo")).toBe(solo);
    expect([...box.runtime.volumes.keys()]).toEqual(volumes);
  });

  it.each([["up"], ["up", "s"]])(
    "%s %s replaces a changed provider the same way",
    async (...up) => {
      const box = await project(PROJECT);
      await box.ok("up");
      const solo = idOf(box, "solo");
      takeCalls(box);
      // Nothing the consumer sees changes.
      await setAssets(box, PROJECT.replace("use: store", "use: store, ports: { http: 8123 }"));
      const { stderr } = await box.ok(...up);
      expect(stderr).toContain("also restarting a: uses s");
      expect(takeCalls(box)).toEqual([
        "stop a",
        "remove a",
        "stop s",
        "remove s",
        "create s",
        "create a",
      ]);
      expect(idOf(box, "solo")).toBe(solo);
    },
  );

  it("does not start consumers that were stopped", async () => {
    const box = await project(PROJECT);
    await box.ok("up", "s");
    await box.ok("up", "s", "--recreate");
    await box.ok("restart", "s");
    expect(running(box)).toEqual(["s"]);
  });

  it("leaves consumers stopped when the provider does not come back", async () => {
    const box = await project(PROJECT);
    await box.ok("up");
    box.runtime.onExec = (service) => ({ exitCode: service.startsWith("s/") ? 1 : 0 });
    const { code, stderr } = await box.lam(["restart", "s"]);
    expect(code).toBe(5);
    expect(stderr).toContain("a/main was not started: s/main failed");
    expect(running(box)).not.toContain("a");
  });

  it("re-locking a provider only touches what depends on it", async () => {
    const box = await project(PROJECT);
    await box.ok("up");
    const before = await readLock(box);
    const solo = idOf(box, "solo");
    await box.write("s.lam.yaml", STORE.replace("example/store:1", "example/store:2"));
    await setAssets(box, PROJECT.replace("use: store", "use: ./s.lam.yaml"));
    takeCalls(box);
    await box.ok("up");
    const after = await readLock(box);
    expect(after.assets.s!.images.main!.ref).toBe("example/store:2");
    expect(after.assets.solo).toEqual(before.assets.solo);
    expect(after.assets.a).toEqual(before.assets.a);
    expect(takeCalls(box).filter((call) => call.startsWith("create"))).toEqual([
      "create s",
      "create a",
    ]);
    expect(idOf(box, "solo")).toBe(solo);
  });
});

describe("AC-05.15: outputs of a provider", () => {
  it("are those of the internal view, and secrets stay masked", async () => {
    const box = await project("b: { use: bus, with: { size: 2 } }");
    await box.ok("install");
    const shown = JSON.parse((await box.ok("plan", "--json")).stdout) as {
      plan: { instances: { name: string; services: { env: Record<string, string> }[] }[] };
    };
    const { env } = shown.plan.instances.find(({ name }) => name === "b")!.services[0]!;
    expect(env).toEqual({ STORE_URL: "••••", STORE_HOST: "b-storage-main:80" });

    box.runtime.onExec = () => ({
      exitCode: 0,
      stderr: "",
    });
    const up = await box.ok("up", "--verbose");
    expect(up.stderr + up.stdout).not.toContain("store-secret");
    const planned = box.runtime.prepared!.plan.instances.find(({ name }) => name === "b")!;
    expect(planned.services[0]!.env.STORE_URL).toEqual({
      value: "http://store-secret@b-storage-main:80/1",
      secret: true,
    });

    box.runtime.logLines.set("b/main", [
      { service: "b/main", stream: "stderr", time: "2026-01-01T00:00:00Z", line: "store-secret" },
    ]);
    box.runtime.onExec = (service) => ({ exitCode: service === "b/main" ? 1 : 0 });
    const failed = await box.lam(["up", "--recreate"]);
    expect(failed.code).toBe(5);
    expect(failed.stderr).not.toContain("store-secret");
  });
});

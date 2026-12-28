import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LamError, updateProjectsRegistry } from "@lam/core";
import { exportCompose, renderCompose } from "@lam/runtime-docker";
import { type FakeRuntime, ListOutputSchema, StatusOutputSchema } from "@lam/testkit";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

/** Two services, the second depending on the first, with hooks and a volume. */
const DUO = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: duo, version: 1.0.0 }
spec:
  parameters:
    greeting: { type: string, default: hello }
    level: { type: integer, default: 1 }
    token: { type: string, default: hunter2secret, secret: true }
  services:
    store:
      image: example/store:1
      env: { LEVEL: "\${params.level}" }
      volumes: [{ name: data, path: /data }]
      readiness: { exec: [ready-store], interval: 10ms, timeout: 1s, retries: 3 }
    api:
      image: example/api:1
      dependsOn: [store]
      env: { GREETING: "\${params.greeting}", TOKEN: "\${params.token}" }
      ports: [{ name: http, container: 80, preferredHost: 8123 }]
      files: [{ target: /etc/api.conf, template: "greeting={{params.greeting}}" }]
      readiness:
        allOf: [{ exec: [ready-api] }, { log: { pattern: "^started" } }]
        interval: 10ms
        timeout: 1s
        retries: 3
  outputs: { url: "http://\${service.api.host}:\${service.api.ports.http}" }
  hooks:
    postStart:
      - { name: first, exec: { service: store, command: [hook-first] } }
      - { name: second, exec: { service: api, command: [hook-second] } }
    preStop:
      - { name: flush, exec: { service: store, command: [hook-flush] } }
`;
const SOLO = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: solo, version: 1.0.0 }
spec:
  services:
    main:
      image: example/solo:1
      volumes: [{ name: data, path: /data }]
      ports: [{ name: http, container: 80, preferredHost: 8200 }]
      readiness: { exec: [ready-solo], interval: 10ms, timeout: 1s, retries: 3 }
  outputs: { url: "http://\${service.main.host}:\${service.main.ports.http}" }
`;
const YAML = `assets:
  duo: { use: ./duo.lam.yaml }
  solo: { use: ./solo.lam.yaml }
`;

/** A project with both assets. The api logs its start line whenever it starts. */
async function project(yaml = YAML): Promise<Sandbox> {
  const box = await Sandbox.project(yaml);
  await box.write("duo.lam.yaml", DUO);
  await box.write("solo.lam.yaml", SOLO);
  box.runtime.onStart = (service) => logStart(box.runtime, service.key, service.startedAt);
  return box;
}

function logStart(runtime: FakeRuntime, key: string, time: string): void {
  const lines = runtime.logLines.get(key) ?? [];
  lines.push({ service: key, stream: "stdout", time, line: `started with hunter2secret` });
  runtime.logLines.set(key, lines);
}

const ids = (box: Sandbox) =>
  Object.fromEntries(
    [...box.runtime.containers.values()].map((item) => [item.key, item.containerId]),
  );

/** Calls since the last look, without the readiness probes. */
function takeCalls(box: Sandbox): string[] {
  return box.runtime.calls.splice(0).filter((call) => !/ ready-|^resolve |^pull /.test(call));
}

const setYaml = (box: Sandbox, text: string) =>
  box.write("lam.yaml", `lamVersion: 1\nname: shop\n${text}`);

describe("compose file", () => {
  it("AC-03.1, AC-03.3, AC-07.8: is the same on every machine and labels every service", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "postgres@16", "--as", "db");
    await box.ok("install", "redis", "--as", "cache");
    // The redis probe needs a real server. The file is written before that matters.
    await box.lam(["up", "--wait-timeout", "10ms"]);
    const { plan, input } = box.runtime.prepared!;
    const fixed = { ...plan, project: { ...plan.project, id: "shop-000000", dir: "/work/shop" } };
    const volumes = new Map(
      [...input.volumes].map(([key, volume]) => [
        key,
        { ...volume, name: `lam-shop-000000-${key.replace("/", "-")}` },
      ]),
    );
    const text = renderCompose(fixed, { ...input, volumes }, { os: "win32" });
    expect(text).toMatchSnapshot();
    const on = (os: NodeJS.Platform) => renderCompose(fixed, { ...input, volumes }, { os });
    expect(on("darwin")).toBe(text);
    expect(on("linux")).toMatchSnapshot("AC-07.8: linux");
    expect(text).not.toContain("extra_hosts");
    expect(on("linux").match(/- "host\.docker\.internal:host-gateway"/g)).toHaveLength(2);
    expect(text.match(/dev\.lam\.project: "shop-000000"/g)).toHaveLength(2);
    expect(text.match(/dev\.lam\.instance: /g)).toHaveLength(2);
    expect(text.match(/host_ip: "127\.0\.0\.1"/g)).toHaveLength(2);
    expect(exportCompose(fixed, "files").text).not.toMatch(/\.lam|dev\.lam|work\/shop/);
  });

  it("AC-03.2: a wide bind address warns on every up, also when nothing changes", async () => {
    const box = await project(`settings: { bindAddress: 0.0.0.0 }\n${YAML}`);
    expect((await box.ok("up")).stderr).toContain("reachable from other machines");
    const second = await box.ok("up");
    expect(second.stdout).toContain("already running");
    expect(second.stderr).toContain("reachable from other machines");
    await setYaml(box, YAML);
    expect((await box.ok("up")).stderr).not.toContain("reachable");
  });
});

describe("lamctl up", () => {
  it("AC-03.17: starts dependencies first, stops them last, and runs hooks once", async () => {
    const box = await project();
    await box.ok("up", "duo");
    expect(takeCalls(box)).toEqual([
      "create duo/store",
      "create duo/api",
      "exec duo/store hook-first",
      "exec duo/api hook-second",
    ]);
    const before = ids(box);
    const state = await box.read(".lam/state.json");
    await box.ok("up", "duo");
    expect(takeCalls(box)).toEqual([]);
    expect(ids(box)).toEqual(before);
    // The fast path writes nothing.
    expect(await box.read(".lam/state.json")).toBe(state);
    await box.ok("down", "duo");
    expect(takeCalls(box)).toEqual([
      "exec duo/store hook-flush",
      "stop duo/api",
      "remove duo/api",
      "stop duo/store",
      "remove duo/store",
      expect.stringContaining("rm network"),
    ]);
    expect([...box.runtime.volumes.values()].map(({ key }) => key)).toEqual(["duo/data"]);
  });

  it("AC-03.17: a failed readiness blocks consumers and keeps healthy peers", async () => {
    const box = await project();
    let broken = true;
    box.runtime.onExec = (_service, [command]) => ({
      exitCode: broken && command === "ready-store" ? 1 : 0,
    });
    box.runtime.logLines.set("duo/store", [
      { service: "duo/store", stream: "stderr", time: "", line: "bad token hunter2secret" },
    ]);
    const failed = await box.lam(["up"]);
    expect(failed.code).toBe(5);
    expect(failed.stderr).toContain("LAM_E_HEALTH_TIMEOUT: duo/store");
    expect(failed.stderr).toContain("| bad token ••••");
    expect(failed.stderr).not.toContain("hunter2secret");
    expect(failed.stderr).toContain("duo/api was not started: duo/store failed");
    expect(Object.keys(ids(box)).sort()).toEqual(["duo/store", "solo/main"]);
    const solo = ids(box)["solo/main"];
    takeCalls(box);

    broken = false;
    await box.ok("up");
    expect(ids(box)["solo/main"]).toBe(solo);
    expect(takeCalls(box)).toEqual([
      "create duo/api",
      "exec duo/store hook-first",
      "exec duo/api hook-second",
    ]);
  });

  it("AC-03.17: only lines of the current start count for a log probe", async () => {
    const box = await project();
    await box.ok("up", "duo");
    await box.runtime.stop([box.runtime.get("duo/api").containerId]);
    box.runtime.onStart = () => undefined;
    const result = await box.lam(["up", "duo"]);
    expect(result.code).toBe(5);
    expect(result.stderr).toContain("duo/api");
  });

  it("AC-03.17, AC-03.28: a failed postStart exits 8 and is retried from that step", async () => {
    const box = await project();
    let broken = true;
    box.runtime.onExec = (_service, [command]) =>
      broken && command === "hook-second" ? { exitCode: 3, stderr: "no hunter2secret" } : {};
    const failed = await box.lam(["up"]);
    expect(failed.code).toBe(8);
    expect(failed.stderr).toContain(
      "LAM_E_HOOK_FAILED: duo: postStart second failed: exit code 3: no ••••",
    );
    expect(takeCalls(box)).toContain("exec duo/store hook-first");
    broken = false;
    await box.ok("up");
    expect(takeCalls(box)).toEqual(["exec duo/api hook-second"]);
  });

  it("AC-03.17: a failed preStop blocks the stop unless forced, and data stays", async () => {
    const box = await project();
    await box.ok("up");
    takeCalls(box);
    box.runtime.onExec = (_service, [command]) => (command === "hook-flush" ? { exitCode: 1 } : {});
    const blocked = await box.lam(["down", "duo"]);
    expect(blocked.code).toBe(8);
    expect(blocked.stderr).toContain("LAM_E_HOOK_FAILED: duo: preStop flush failed");
    expect(Object.keys(ids(box))).toContain("duo/store");
    await box.ok("down", "duo", "--force");
    expect(Object.keys(ids(box))).toEqual(["solo/main"]);
    expect(box.runtime.volumes.size).toBe(2);
  });

  it("AC-03.17: skips preStop of a crashed container", async () => {
    const box = await project();
    await box.ok("up", "duo");
    box.runtime.get("duo/store").status = "exited";
    takeCalls(box);
    const { stderr } = await box.ok("down", "duo");
    expect(stderr).toContain("skipped preStop flush, store is not running");
    expect(takeCalls(box)).not.toContain("exec duo/store hook-flush");
  });

  it("AC-03.18: starts stopped containers and restarts an unhealthy one only once", async () => {
    const box = await project();
    await box.ok("up");
    const before = ids(box);
    box.runtime.get("solo/main").status = "exited";
    takeCalls(box);
    await box.ok("up");
    expect(takeCalls(box)).toEqual(["start solo/main"]);
    expect(ids(box)).toEqual(before);

    box.runtime.onExec = (_service, [command]) => (command === "ready-solo" ? { exitCode: 1 } : {});
    expect((await box.lam(["up"])).code).toBe(5);
    expect(takeCalls(box)).toEqual(["stop solo/main", "start solo/main"]);
    expect(ids(box)).toEqual(before);
  });

  it("AC-03.18: repairs generated files and recreates only the service that uses them", async () => {
    const box = await project();
    await box.ok("up");
    const before = ids(box);
    await rm(join(box.dir, ".lam", "generated"), { recursive: true });
    await box.ok("up");
    expect(ids(box)).toMatchObject({
      "duo/store": before["duo/store"],
      "solo/main": before["solo/main"],
    });
    expect(ids(box)["duo/api"]).not.toBe(before["duo/api"]);
  });

  it("AC-03.19: Ctrl-C exits 130, keeps what started and the next run finishes", async () => {
    const box = await project();
    const cancel = new AbortController();
    const { onStart } = box.runtime;
    box.runtime.onStart = (service) => {
      onStart(service);
      if (service.key === "duo/store") cancel.abort();
    };
    const result = await box.lam(["up", "duo"], box.dir, cancel.signal);
    expect(result.code).toBe(130);
    expect(result.stderr).toMatch(
      /LAM_E_INTERRUPTED: interrupted; still there: lam-shop-\w+-duo-store/,
    );
    expect(result.stderr).toContain("lamctl down");
    const state = JSON.parse(await box.read(".lam/state.json")) as { pendingOperation: object };
    expect(state.pendingOperation).toMatchObject({ kind: "up", targets: ["duo"] });
    await expect(box.read(".lam/lock.pid")).rejects.toThrow("ENOENT");
    const store = ids(box)["duo/store"];
    box.runtime.onStart = onStart;
    takeCalls(box);
    await box.ok("up", "duo");
    expect(ids(box)["duo/store"]).toBe(store);
    expect(takeCalls(box)[0]).toBe("create duo/api");
  });

  it("AC-03.20: keeps its own pin, rejects a foreign one and replaces a stolen port", async () => {
    const box = await project(
      "assets:\n  duo: { use: ./duo.lam.yaml }\n  solo: { use: ./solo.lam.yaml, ports: { http: 9000 } }\n",
    );
    const foreign = new Set<number>();
    box.services.probe = {
      // Ports of our own containers are busy as well.
      isFree: (port) =>
        Promise.resolve(
          !foreign.has(port) &&
            ![...box.runtime.containers.values()].some(
              ({ status, ports }) =>
                status === "running" && ports.some(({ host }) => host === port),
            ),
        ),
      excludedRanges: () => Promise.resolve([]),
    };
    await box.ok("up");
    expect((await box.ok("up")).stdout).toContain("already running");
    await box.ok("up", "--recreate");
    expect(box.runtime.get("duo/api").ports[0]!.host).toBe(8123);

    await box.ok("down");
    foreign.add(8123);
    await box.ok("up", "duo");
    const { host } = box.runtime.get("duo/api").ports[0]!;
    expect(host).toBeGreaterThanOrEqual(20_000);
    const { plan } = JSON.parse((await box.ok("plan", "duo", "--json")).stdout) as {
      plan: { instances: { outputs: { host: { url: { value: string } } } }[] };
    };
    expect(JSON.stringify(plan)).toContain(`http://127.0.0.1:${host}`);

    foreign.add(9000);
    const blocked = await box.lam(["up"]);
    expect(blocked.code).toBe(7);
    expect(blocked.stderr).toContain("LAM_E_PORT_IN_USE");
    expect((await box.lam(["up", "--dry-run"])).code).toBe(7);
  });

  it("AC-03.23: a change in one service keeps its sibling", async () => {
    const box = await project();
    await box.ok("up");
    const before = ids(box);
    await setYaml(box, YAML.replace("./duo.lam.yaml", "./duo.lam.yaml, with: { greeting: hi }"));
    await box.ok("up");
    expect(ids(box)).toMatchObject({
      "duo/store": before["duo/store"],
      "solo/main": before["solo/main"],
    });
    expect(ids(box)["duo/api"]).not.toBe(before["duo/api"]);
  });

  it("AC-03.23, AC-03.27: profiles leave declared instances alone", async () => {
    const box = await project();
    await box.ok("up");
    const before = ids(box);
    const profiles = "profiles: { default: [duo], small: [solo] }\n";
    await setYaml(box, YAML + profiles);
    await box.ok("up");
    await box.ok("up", "--profile", "small");
    expect(ids(box)).toEqual(before);

    // solo is still declared but outside the default profile; duo is gone.
    await setYaml(
      box,
      "assets:\n  solo: { use: ./solo.lam.yaml }\nprofiles: { default: [solo] }\n",
    );
    await box.ok("up", "solo");
    expect(ids(box)).toEqual(before);
    await box.ok("up");
    expect(Object.keys(ids(box))).toEqual(["solo/main"]);

    await setYaml(box, YAML + profiles);
    await box.ok("up", "duo");
    await box.ok("down", "--profile", "small");
    expect(Object.keys(ids(box)).sort()).toEqual(["duo/api", "duo/store"]);
    await setYaml(box, `${YAML.replace("solo.lam.yaml }", "solo.lam.yaml, enabled: false }")}`);
    await box.ok("up");
    expect(Object.keys(ids(box)).sort()).toEqual(["duo/api", "duo/store"]);
  });

  it("restart replaces an instance and those that use it", async () => {
    const box = await project();
    await box.ok("up");
    const before = ids(box);
    await box.ok("restart", "solo");
    expect(ids(box)).toMatchObject({ "duo/store": before["duo/store"] });
    expect(ids(box)["solo/main"]).not.toBe(before["solo/main"]);
  });
});

describe("previews", () => {
  it("AC-03.16: diff and --dry-run match the next up and change nothing", async () => {
    const box = await project();
    const missing = await box.lam(["diff"]);
    expect(missing.code).toBe(6);
    expect(missing.stderr).toContain("lamctl install");
    await box.ok("install");
    box.runtime.localImages.clear();
    const files = await box.snapshot();
    takeCalls(box);

    const parse = (text: string) => JSON.parse(text) as { changes: { services: object[] } };
    const first = parse((await box.ok("diff", "--json")).stdout);
    expect(first).toMatchObject({
      changes: {
        services: [
          { service: "duo/api", action: "create" },
          { service: "duo/store", action: "create" },
          { service: "solo/main", action: "create" },
        ],
        volumes: [
          { volume: "duo/data", action: "create" },
          { volume: "solo/data", action: "create" },
        ],
      },
      ports: [
        { port: "duo.http", from: null, to: 8123 },
        { port: "solo.http", from: null, to: 8200 },
      ],
    });
    const dry = await box.ok("up", "--dry-run", "--json");
    expect(parse(dry.stdout)).toMatchObject({
      ...first,
      downloads: ["example/store:1", "example/api:1", "example/solo:1"],
    });
    const offline = await box.lam(["up", "--dry-run", "--offline"]);
    expect(offline.code).toBe(6);
    expect(offline.stderr).toContain("example/api:1 is not available locally");
    expect(await box.snapshot()).toEqual(files);
    expect(box.runtime.calls).toEqual([]);

    await box.ok("up");
    expect(
      takeCalls(box)
        .filter((call) => call.startsWith("create"))
        .sort(),
    ).toEqual(["create duo/api", "create duo/store", "create solo/main"]);
    const after = parse((await box.ok("diff", "--json")).stdout);
    expect(after).toMatchObject({ ports: [] });
    expect(
      after.changes.services.every((item) => "action" in item && item.action === "unchanged"),
    ).toBe(true);
    await setYaml(box, "assets:\n  duo: { use: 7 }\n");
    expect((await box.lam(["up", "--dry-run"])).code).toBe(3);
  });

  it("AC-03.15: removal, disabling and renaming show up before they happen", async () => {
    const box = await project();
    await box.ok("up");
    await setYaml(
      box,
      "assets:\n  duo: { use: ./duo.lam.yaml, enabled: false }\n  single: { use: ./solo.lam.yaml }\n",
    );
    await box.ok("install");
    const { stdout } = await box.ok("diff", "--json");
    expect(JSON.parse(stdout)).toMatchObject({
      changes: {
        services: [
          { service: "duo/api", action: "remove" },
          { service: "duo/store", action: "remove" },
          { service: "single/main", action: "create" },
          { service: "solo/main", action: "remove" },
        ],
        renames: [{ from: "solo", to: "single" }],
      },
    });
    const { stderr } = await box.ok("up");
    expect(stderr).toContain("solo looks renamed to single");
    expect(Object.keys(ids(box))).toEqual(["single/main"]);
    expect([...box.runtime.volumes.values()].map(({ key }) => key).sort()).toEqual([
      "duo/data",
      "single/data",
      "solo/data",
    ]);
  });
});

describe("live install and uninstall", () => {
  it("AC-03.14: starts only the new instance in a running project", async () => {
    const box = await project("assets:\n  duo: { use: ./duo.lam.yaml }\n");
    await box.ok("up");
    const before = ids(box);
    await box.ok("install", "./solo.lam.yaml");
    expect(ids(box)).toMatchObject(before);
    expect(Object.keys(ids(box))).toContain("solo/main");
    takeCalls(box);
    await box.ok("install", "./solo.lam.yaml", "--as", "later", "--no-up");
    expect(takeCalls(box)).toEqual([]);

    const files = [await box.read("lam.yaml"), await box.read("lam.lock")];
    box.runtime.localImages.clear();
    const offline = await box.lam(["install", "./solo.lam.yaml", "--as", "third", "--offline"]);
    expect(offline.code).toBe(6);
    expect([await box.read("lam.yaml"), await box.read("lam.lock")]).toEqual(files);
  });

  it("AC-03.14: uninstall stops the containers, and deletes data only when confirmed", async () => {
    const box = await project();
    await box.ok("up");
    await box.ok("uninstall", "duo");
    expect(Object.keys(ids(box))).toEqual(["solo/main"]);
    expect(box.runtime.volumes.size).toBe(2);
    const yaml = await box.read("lam.yaml");
    const refused = await box.lam(["uninstall", "solo", "--purge"]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("LAM_E_CONFIRMATION_REQUIRED");
    expect(refused.stderr).toContain("solo/data");
    box.services.ask = () => Promise.resolve("n");
    await box.ok("uninstall", "solo", "--purge");
    expect(await box.read("lam.yaml")).toBe(yaml);
    expect(Object.keys(ids(box))).toEqual(["solo/main"]);
    box.services.ask = () => Promise.resolve("y");
    await box.ok("uninstall", "solo", "--purge");
    expect([...box.runtime.volumes.values()].map(({ key }) => key)).toEqual(["duo/data"]);
  });
});

describe("lamctl clean", () => {
  it("AC-03.15: removes abandoned containers and keeps everything doubtful", async () => {
    const box = await project();
    await box.ok("up");
    const gone = join(box.root, "gone");
    const foreign = (projectId: string, projectPath?: string) => {
      const containerId = `x-${projectId}`;
      box.runtime.containers.set(containerId, {
        ...box.runtime.get("solo/main"),
        projectId,
        containerId,
        containerName: projectId,
        ...(projectPath === undefined ? {} : { projectPath }),
      });
    };
    foreign("abandoned", gone);
    const clone = join(box.root, "clone");
    await mkdir(clone);
    await writeFile(join(clone, "lam.yaml"), "lamVersion: 1\nname: x\n");
    foreign("unclear", clone);
    box.runtime.unknown.push("half-labelled");
    await setYaml(box, "assets:\n  duo: { use: ./duo.lam.yaml }\n");

    const refused = await box.lam(["clean"]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toMatch(/abandoned +.*gone no longer exists/);
    expect(refused.stderr).toContain("keeping unclear");
    expect(refused.stderr).toContain("keeping half-labelled");
    box.services.ask = () => Promise.resolve("");
    await box.ok("clean");
    expect(box.runtime.containers.size).toBe(5);
    const { stdout } = await box.ok("clean", "-y", "--json");
    expect(JSON.parse(stdout)).toMatchObject({
      removed: [{ name: "abandoned" }, { reason: "no longer in lam.yaml" }],
    });
    expect([...box.runtime.containers.values()].map(({ projectId }) => projectId)).toContain(
      "unclear",
    );
    expect(Object.keys(ids(box))).toContain("duo/store");
    expect(box.runtime.volumes.size).toBe(2);
    expect((await box.ok("clean")).stdout).toContain("Nothing to clean");
  });
});

describe("project identity", () => {
  it("AC-03.26: a moved project keeps its data, also without its state", async () => {
    const box = await project();
    await box.ok("up");
    const [volumes, before] = [[...box.runtime.volumes.keys()], ids(box)];
    const moved = join(box.root, "moved");
    await rename(box.dir, moved);
    expect((await box.lam(["up"], moved)).code).toBe(0);
    expect([...box.runtime.volumes.keys()]).toEqual(volumes);
    expect(box.runtime.containers.size).toBe(3);
    // Only the api mounts files of the project.
    expect(ids(box)).toMatchObject({ "duo/store": before["duo/store"] });
    expect(ids(box)["duo/api"]).not.toBe(before["duo/api"]);

    await rm(join(moved, ".lam"), { recursive: true });
    expect((await box.lam(["up"], moved)).code).toBe(0);
    expect([...box.runtime.volumes.keys()]).toEqual(volumes);
    expect(box.runtime.containers.size).toBe(3);

    // A fresh clone at the old place is another project.
    for (const name of ["duo.lam.yaml", "solo.lam.yaml"])
      await box.write(name, name.startsWith("duo") ? DUO : SOLO);
    await setYaml(box, YAML);
    await box.ok("up");
    expect(box.runtime.volumes.size).toBe(4);
    expect(box.runtime.containers.size).toBe(6);
    expect((await box.ok("clean")).stdout).toContain("Nothing to clean");
  });

  it("AC-03.29: projects that apply together all end up in projects.json", async () => {
    const box = await Sandbox.create();
    const home = join(box.root, "home");
    const names = Array.from({ length: 8 }, (_, index) => `project-${index}`);
    const add = (name: string) =>
      updateProjectsRegistry(home, (registry) => {
        registry.projects[name] = { path: `/work/${name}` };
      });
    await Promise.all(names.map(add));
    const read = async () =>
      JSON.parse(await box.read("../home/projects.json")) as { projects: object };
    expect(Object.keys((await read()).projects).sort()).toEqual(names);

    // A change that fails halfway leaves the file as it was.
    const failing = updateProjectsRegistry(home, () => {
      throw new Error("interrupted");
    });
    await expect(failing).rejects.toThrow("interrupted");
    expect(Object.keys((await read()).projects)).toHaveLength(8);

    await writeFile(join(home, "projects.json"), '{"projectsVersion": 1, "proj');
    expect((await add("fresh")).notice).toContain("damaged");
    expect(Object.keys((await read()).projects)).toEqual(["fresh"]);
    const files = Object.keys(await box.snapshot());
    expect(files.some((file) => file.includes("projects.json.bak-"))).toBe(true);
  });
});

describe("other commands", () => {
  it("status and list describe what runs", async () => {
    const box = await project();
    await box.ok("up", "duo");
    const status = StatusOutputSchema.parse(JSON.parse((await box.ok("status", "--json")).stdout));
    expect(status.services.map(({ service, state, health }) => [service, state, health])).toEqual([
      ["duo/api", "running", "healthy"],
      ["duo/store", "running", "healthy"],
      ["solo/main", "missing", "unhealthy"],
    ]);
    const list = ListOutputSchema.parse(JSON.parse((await box.ok("list", "--json")).stdout));
    expect(list.instances.map(({ state }) => state)).toEqual(["running", "stopped"]);
    box.runtime.unavailable = new LamError("LAM_E_RUNTIME_UNAVAILABLE", "Docker is not running");
    expect((await box.ok("list")).stdout).toContain("unknown");
    expect((await box.lam(["status"])).code).toBe(4);
  });

  it("uninstall works without Docker when nothing ever ran", async () => {
    const box = await project();
    box.runtime.unavailable = new LamError("LAM_E_RUNTIME_UNAVAILABLE", "Docker is not running");
    await box.ok("uninstall", "duo");
    expect(await box.read("lam.yaml")).not.toContain("duo");
  });

  it("down names an unknown instance", async () => {
    const box = await project();
    const result = await box.lam(["down", "dou"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("did you mean `duo`");
  });
});

import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { LamError } from "@lam/core";
import { describe, expect, it } from "vitest";
import { useFakeHelper } from "./portable.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

useFakeHelper();

interface Check {
  id: string;
  status: "pass" | "warn" | "fail";
  message: string;
  hint: string | null;
  code: string | null;
}

const ASSET = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: api, version: 1.0.0 }
spec:
  eula: { id: api-terms, url: "https://example.com/terms", text: For tests only }
  services:
    main:
      image: example/api:1
      ports: [{ name: http, container: 80 }]
      files: [{ target: /etc/api, template: hello }]
      readiness: { exec: ["true"], interval: 10ms }
`;

async function project(): Promise<Sandbox> {
  const box = await Sandbox.project(
    "assets: { api: { use: ./api.lam.yaml, ports: { http: 18099 } } }\n",
  );
  await box.write("api.lam.yaml", ASSET);
  box.env.LAM_ACCEPT_EULA = "api-terms";
  return box;
}

/** Run doctor, check that it changed nothing, and return its checks by ID. */
async function examine(box: Sandbox, ...flags: string[]) {
  const before = await box.snapshot();
  const calls = box.runtime.calls.length;
  const { code, stdout, stderr } = await box.lam(["doctor", "--json", ...flags]);
  expect(await box.snapshot()).toEqual(before);
  expect(box.runtime.calls.slice(calls)).toEqual([]);
  const { ok, checks } = JSON.parse(stdout) as { ok: boolean; checks: Check[] };
  expect(ok, stderr).toBe(code === 0);
  expect(ok).toBe(checks.every(({ status }) => status !== "fail"));
  for (const { status, hint, code: error } of checks) {
    expect(hint === null).toBe(status === "pass");
    expect(error === null).toBe(status !== "fail");
  }
  return { code, checks: Object.fromEntries(checks.map((check) => [check.id, check])) };
}

const statuses = (checks: Record<string, Check>, status: Check["status"]) =>
  Object.values(checks).flatMap((check) => (check.status === status ? [check.id] : []));

describe("lamctl doctor", () => {
  it("AC-09.6: has nothing to say about a project that runs", async () => {
    const box = await project();
    await box.ok("pull");
    await box.ok("up");
    const { code, checks } = await examine(box, "--offline");
    expect(code).toBe(0);
    expect(statuses(checks, "pass").sort()).toEqual(
      "clock disk generated-files images licenses lock memory plan ports process-lock project reserved-ports runtime state".split(
        " ",
      ),
    );
    const { stdout } = await box.ok("doctor");
    expect(stdout).toContain("ports: every pinned port is free or in use by its instance");
  });

  it("AC-09.6: warns when Docker has too little memory for Service Bus", async () => {
    const box = await Sandbox.project("assets: { bus: { use: azure-service-bus } }\n");
    box.env.LAM_ACCEPT_EULA = "azure-service-bus";
    await box.ok("install");
    box.runtime.memoryBytes = 2 * 1024 ** 3;
    const { code, checks } = await examine(box);
    expect(checks.memory).toMatchObject({ status: "warn" });
    expect(checks.memory!.message).toContain("bus needs Docker to have 4 GiB of memory");
    expect(checks.memory!.message).toContain(
      "expected to use 3.2 GB of memory, but Docker has 2.1 GB",
    );
    expect(code).toBe(0);
  });

  it("AC-09.11: a foreign pin, a missing license and an outdated lock are failures", async () => {
    const box = await project();
    await box.ok("pull");
    box.services.probe = {
      isFree: (port) => Promise.resolve(port !== 18099),
      excludedRanges: () => Promise.resolve([]),
    };
    delete box.env.LAM_ACCEPT_EULA;
    const { code, checks } = await examine(box);
    expect(statuses(checks, "fail")).toEqual(["licenses", "ports"]);
    expect(checks.ports).toMatchObject({ code: "LAM_E_PORT_IN_USE" });
    expect(checks.ports!.message).toContain("port 18099 for api is taken");
    expect(checks.licenses!.hint).toContain("LAM_ACCEPT_EULA=api-terms");
    expect(code).toBe(3);

    await box.write("lam.yaml", (await box.read("lam.yaml")).replace("api: {", "web: {"));
    const outdated = await examine(box);
    expect(outdated.checks.lock).toMatchObject({
      status: "fail",
      code: "LAM_E_LOCK_MISMATCH",
      hint: "run lamctl install",
    });
    expect(outdated.code).toBe(3);
    await rm(join(box.dir, "lam.lock"));
    expect((await examine(box)).checks.lock!.message).toContain("lam.lock is missing");
  });

  it("AC-09.11: the port of a running instance is its own", async () => {
    const box = await project();
    await box.ok("up");
    box.services.probe = {
      isFree: (port) => Promise.resolve(port !== 18099),
      excludedRanges: () => Promise.resolve([]),
    };
    expect((await examine(box)).checks.ports).toMatchObject({ status: "pass" });
    box.services.probe.excludedRanges = () => Promise.resolve([[18000, 18100]]);
    expect((await examine(box)).checks["reserved-ports"]!.message).toContain("18099 for api");
  });

  it("AC-09.11: names what repairs an abandoned lock and missing files", async () => {
    const box = await project();
    await box.ok("up");
    await box.write(".lam/lock.pid", "999999999\n");
    await rm(join(box.dir, ".lam", "generated"), { recursive: true });
    const { code, checks } = await examine(box);
    expect(statuses(checks, "warn").sort()).toEqual(["generated-files", "images", "process-lock"]);
    expect(checks["process-lock"]!.message).toContain("pid 999999999");
    expect(checks["process-lock"]!.hint).toContain("lamctl up");
    expect(checks["generated-files"]).toMatchObject({
      message: "generated files of api/main are missing or changed",
      hint: "run lamctl up, which writes them again",
    });
    expect(code).toBe(0);
    await box.ok("up");
    expect(statuses((await examine(box)).checks, "warn")).toEqual(["images"]);
    await box.write(".lam/lock.pid", `${process.pid}\n`);
    expect((await examine(box)).checks["process-lock"]!.message).toContain(
      "another lamctl process",
    );
  });

  it("missing images matter when lamctl is offline", async () => {
    const box = await project();
    await box.ok("install");
    box.runtime.localImages.clear();
    const online = await examine(box);
    expect(online.checks.images).toMatchObject({
      status: "warn",
      hint: "run lamctl pull while online",
    });
    expect(online.code).toBe(0);
    const offline = await examine(box, "--offline");
    expect(offline.checks.images).toMatchObject({ status: "fail", code: "LAM_E_OFFLINE_REQUIRED" });
    expect(offline.checks.images!.message).toContain("example/api:1");
    expect(offline.code).toBe(6);
  });

  it("checks the computer without a project, a clock that is off, the disk and Docker", async () => {
    const box = await Sandbox.create();
    box.runtime.clockSkewMs = -400_000;
    box.services.freeSpace = () => Promise.resolve(10 ** 9);
    const { code, checks } = await examine(box);
    expect(Object.keys(checks)).toEqual(["runtime", "clock", "disk"]);
    expect(checks.clock).toMatchObject({ status: "warn" });
    expect(checks.clock!.message).toContain("400 s behind");
    expect(checks.disk!.message).toBe("only 1.0 GB are free");
    expect(code).toBe(0);

    box.runtime.unavailable = new LamError("LAM_E_RUNTIME_UNAVAILABLE", "Docker is not installed");
    expect((await examine(box)).code).toBe(4);
    await mkdir(join(box.dir, "broken"));
    await box.write("broken/lam.yaml", "lamVersion: 1\nassets: 5\n");
    const broken = await box.lam(["doctor"], join(box.dir, "broken"));
    expect(broken.stdout).toMatch(/^[x✖] project: .*lam\.yaml/);
    expect(broken.code).toBe(3);
  });
});

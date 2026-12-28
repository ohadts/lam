import { NetworkGate } from "@lam/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "./program.js";
import { useFakeHelper } from "./portable.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

useFakeHelper();

/** What lamctl asked the network for, by the target of each request. */
let requests: string[] = [];
beforeEach(() => {
  requests = [];
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const { request } = NetworkGate.prototype;
  vi.spyOn(NetworkGate.prototype, "request").mockImplementation(function (
    this: NetworkGate,
    ...args
  ) {
    requests.push(args[2] ?? args[0]);
    return request.apply(this, args);
  });
});
afterEach(() => vi.restoreAllMocks());

const CACHE = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: cache, version: 1.0.0 }
spec:
  services:
    main:
      image: example/cache:1
      ports: [{ name: http, container: 80 }]
      volumes: [{ name: data, path: /data }]
      readiness: { exec: [ready], interval: 10ms }
`;

/** Every command that works on a prepared project, in an order in which all of them succeed. */
const COMMANDS: string[][] = [
  ["up"],
  ["install"],
  ["install", "--frozen-lockfile"],
  ["list"],
  ["info", "cache"],
  ["info", "postgres"],
  ["search", "post"],
  ["plan"],
  ["status"],
  ["status", "--watch"],
  ["diff"],
  ["up", "--dry-run"],
  ["logs"],
  ["exec", "cache", "--", "true"],
  ["env"],
  ["env", "--write"],
  ["run", "--", "node", "-e", "0"],
  ["outputs", "cache"],
  ["open", "cache"],
  ["shell", "cache"],
  ["seed"],
  ["snapshot", "cache", "one"],
  ["snapshots"],
  ["restore", "cache", "one", "--yes"],
  ["reset", "cache", "--yes"],
  ["restart", "cache"],
  ["mock", "replay", "cache"],
  ["mock", "requests", "cache"],
  ["cache", "ls"],
  ["cache", "save"],
  ["cache", "load"],
  ["cache", "prune"],
  ["bundle"],
  ["bundle", "load", "missing.tgz"],
  ["export", "compose", "-o", "out.yaml"],
  ["import", "compose", "missing.yml"],
  ["asset", "new", "mine"],
  ["registry", "list"],
  ["registry", "remove", "team"],
  ["completion", "bash"],
  ["__complete", "--before=up"],
  ["version"],
  ["down"],
  ["clean", "--yes"],
  ["uninstall", "cache"],
  ["init", "--force"],
];
/** These ask the network because the user wants that. */
const ONLINE = [
  "pull",
  "update",
  "registry add",
  "registry sync",
  "doctor",
  "mock record",
  "asset validate",
  "asset test",
];

const box = async (): Promise<Sandbox> => {
  const sandbox = await Sandbox.project("assets: { cache: { use: ./cache.lam.yaml } }\n");
  await sandbox.write("cache.lam.yaml", CACHE);
  sandbox.services.runChild = () => Promise.resolve(0);
  sandbox.services.wait = () => Promise.resolve();
  return sandbox;
};

describe("requests", () => {
  it("AC-11.6: no command asks the network for anything it does not need", async () => {
    const sandbox = await box();
    await sandbox.ok("pull");
    expect([...new Set(requests)].sort()).toEqual(["busybox:1.37", "example/cache:1"]);
    requests = [];
    for (const args of COMMANDS) {
      const stop = new AbortController();
      if (args.includes("--watch")) sandbox.services.wait = () => Promise.resolve(stop.abort());
      await sandbox.lam(args, sandbox.dir, stop.signal);
      expect(requests, `lamctl ${args.join(" ")}`).toEqual([]);
    }
  });

  it("the list above has all commands", () => {
    const tested = COMMANDS.map((args) => args.join(" "));
    const missing: string[] = [];
    const visit = (command: ReturnType<typeof createProgram>, path: string[]): void => {
      for (const item of command.commands) {
        const name = [...path, item.name()];
        const text = name.join(" ");
        if (item.commands.length > 0) visit(item, name);
        else if (
          !ONLINE.includes(text) &&
          !tested.some((args) => `${args} `.startsWith(`${text} `))
        ) {
          missing.push(text);
        }
      }
    };
    visit(
      createProgram(() => Promise.resolve()),
      [],
    );
    expect(missing).toEqual([]);
  });

  it("AC-11.11: up is silent once images are there, although the network is available", async () => {
    const sandbox = await box();
    await sandbox.ok("up");
    expect(new Set(requests)).toEqual(new Set(["example/cache:1"]));
    requests = [];
    await sandbox.ok("down");
    await sandbox.ok("up");
    await sandbox.ok("up", "--recreate");
    expect(requests).toEqual([]);
  });

  it("AC-11.11: search and registry sync only ask the configured registries", async () => {
    const sandbox = await box();
    await sandbox.ok("search", "postgres");
    expect(requests).toEqual([]);
    await sandbox.write(
      "lam.yaml",
      "lamVersion: 1\nname: shop\nregistries: { team: 'git+https://git.invalid/lam.git' }\n",
    );
    sandbox.services.reachable = () => Promise.resolve(false);
    sandbox.services.git = () =>
      ({
        refs: () => Promise.resolve(undefined),
        sync: () => Promise.reject(new Error("no network in this test")),
        view: () => Promise.reject(new Error("no network in this test")),
        resolve: () => Promise.reject(new Error("no network in this test")),
      }) as never;
    for (const args of [
      ["search", "post"],
      ["registry", "sync"],
    ]) {
      requests = [];
      await sandbox.lam(args);
      expect(requests.length, args.join(" ")).toBeGreaterThan(0);
      for (const target of requests) expect(target).toContain("git.invalid");
    }
  });
});

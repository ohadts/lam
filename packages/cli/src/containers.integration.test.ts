import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  WEB,
  buildStandalone,
  cliOf,
  dockerProject,
  lamProcess,
  page,
  removeStandalone,
  statusOf,
} from "./docker-sandbox.test-support.js";

describeDocker("lamctl commands for containers", () => {
  let bundle: string;
  beforeAll(async () => {
    bundle = await buildStandalone();
  });
  afterAll(() => removeStandalone(bundle));

  it("AC-03.21: logs, exec, shell, open, restart and recreate", async () => {
    const box = await dockerProject(
      "assets:\n  one: { use: ./web.lam.yaml, ports: { http: 18111 } }\n  two: { use: ./web.lam.yaml, ports: { http: 18112 } }\nenv: { prefix: { two: TWO_ } }\n",
    );
    await box.write("web.lam.yaml", WEB);
    await box.ok("up");

    const all = (await box.ok("logs")).stdout;
    expect(all).toContain("one/main | ready-to-serve");
    expect(all).toContain("two/main | problem");
    const lines = (await box.ok("logs", "one", "--json")).stdout.trim().split("\n");
    expect(lines.map((line) => JSON.parse(line) as object)).toMatchObject([
      { service: "one/main", stream: expect.stringMatching(/std/) as string },
      { service: "one/main" },
    ]);
    expect((await box.ok("logs", "one", "--tail", "1")).stdout.trim().split("\n")).toHaveLength(1);
    expect((await box.ok("logs", "--since", "2100-01-01T00:00:00Z")).stdout).toBe("");
    expect((await box.lam(["logs", "three"])).code).toBe(2);

    // Follow until the line written afterwards arrives.
    const follow = lamProcess(bundle, box, "logs", "two", "-f", "--json", "--tail", "0");
    const id = (await statusOf(box))["two/main"]!.containerId!;
    let seen: unknown;
    const write = setInterval(() => {
      void execa("docker", ["exec", id, "sh", "-c", "echo appended > /proc/1/fd/1"], {
        reject: false,
      });
    }, 500);
    for await (const line of follow) {
      seen = JSON.parse(line);
      break;
    }
    clearInterval(write);
    follow.kill();
    expect(seen).toMatchObject({ service: "two/main", line: "appended" });

    // Real numbers of Docker, in the output without a terminal.
    const watch = lamProcess(bundle, box, "status", "--watch", "--json");
    for await (const line of watch) {
      const { services } = JSON.parse(line) as { services: Record<string, unknown>[] };
      expect(services).toHaveLength(2);
      for (const service of services) {
        expect(service.cpuPercent).toBeGreaterThanOrEqual(0);
        expect(service.memoryBytes).toBeGreaterThan(100_000);
      }
      break;
    }
    watch.kill();

    const failed = await lamProcess(
      bundle,
      box,
      "exec",
      "one/main",
      "--",
      "sh",
      "-c",
      "echo hi; exit 7",
    );
    expect(failed).toMatchObject({ exitCode: 7, stdout: "hi" });
    // The preferred client does not exist in this image, so sh reads the input.
    const shell = await execa(process.execPath, [cliOf(bundle), "shell", "one"], {
      cwd: box.dir,
      env: box.env,
      input: "echo from-$((40+2))\n",
    });
    expect(shell.stdout).toBe("from-42");
    expect(shell.stderr).toContain("starting sh");

    const urls: string[] = [];
    box.services.openUrl = (url) => Promise.resolve(Boolean(urls.push(url)));
    await box.ok("open", "two");
    expect(urls).toEqual(["http://127.0.0.1:18112/"]);

    const before = await statusOf(box);
    await box.ok("restart", "one");
    const restarted = await statusOf(box);
    expect(restarted["one/main"]!.containerId).not.toBe(before["one/main"]!.containerId);
    expect(restarted["two/main"]!.containerId).toBe(before["two/main"]!.containerId);
    await box.ok("up", "two", "--recreate");
    const recreated = await statusOf(box);
    expect(recreated["two/main"]!.containerId).not.toBe(before["two/main"]!.containerId);
    expect(recreated["one/main"]!.containerId).toBe(restarted["one/main"]!.containerId);
  });

  it("AC-03.12, AC-03.22: an exported stack runs elsewhere, without lamctl", async () => {
    const box = await dockerProject(
      "assets:\n  web: { use: ./web.lam.yaml, with: { text: it-moved }, ports: { http: 18113 } }\n  db: { use: postgres@16, ports: { postgres: 15434 } }\n",
    );
    await box.write("web.lam.yaml", WEB);
    await box.ok("install");
    await mkdir(join(box.root, "out"));
    const { stderr } = await box.ok("export", "compose", "-o", "../out/x.yaml");
    expect(stderr).toContain("contains the credentials");
    const text = await box.read("../out/x.yaml");
    expect(text).not.toMatch(/\.lam|dev\.lam|My Shop/);
    expect((await box.lam(["export", "compose", "-o", "../out/x.yaml"])).code).toBe(2);

    const target = join(box.root, "elsewhere");
    await rename(join(box.root, "out"), target);
    await rm(box.dir, { recursive: true });
    expect((await readdir(target)).sort()).toEqual(["x-files", "x.yaml"]);
    const name = `lam-test-export-${process.pid}`;
    const compose = (...args: string[]) =>
      execa("docker", ["compose", "-p", name, "-f", "x.yaml", ...args], { cwd: target });
    await compose("config", "--quiet");
    try {
      await compose("up", "--detach", "--wait");
      expect(await page(18113)).toBe("it-moved");
      const { stdout } = await compose(
        "exec",
        "-T",
        "db-main",
        "psql",
        "-U",
        "lam",
        "-tAc",
        "select 1",
      );
      expect(stdout.trim()).toBe("1");
    } finally {
      await compose("down", "--volumes");
    }
  });
});

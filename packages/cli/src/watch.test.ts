import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

const web = (name: string): string => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: 1.0.0 }
spec:
  services:
    main:
      image: example/${name}:1
      ports: [{ name: http, container: 80 }]
      readiness: { exec: [ready], interval: 10ms }
`;

/** A terminal whose keys are pressed one after the other, each after a new picture. */
async function terminal(keys: string[]) {
  const box = await Sandbox.project(
    "assets: { a: { use: ./a.lam.yaml }, b: { use: ./b.lam.yaml } }\n",
  );
  for (const name of ["a", "b"]) await box.write(`${name}.lam.yaml`, web(name));
  await box.ok("up");
  const pictures: string[] = [];
  let output = "";
  let press: (key: string) => void = () => undefined;
  let released = 0;
  let now = Date.parse(box.runtime.get("a/main").startedAt) + 90_000;
  Object.assign(box.services, {
    now: () => now,
    keys: (onKey: (key: string) => void) => {
      press = onKey;
      return () => void released++;
    },
    screen: {
      columns: 100,
      rows: 12,
      write: (text: string) => {
        output += text;
        if (text.startsWith("\u001B[H")) pictures.push(text.slice(7));
      },
    },
    // Time only passes when the view waits for it.
    wait: (ms: number) => {
      now += ms;
      const key = keys.shift();
      if (key !== undefined && key !== "") press(key);
      return new Promise<void>((resolve) =>
        setTimeout(resolve, key === undefined ? 60_000 : 0).unref(),
      );
    },
  });
  return { box, pictures, output: () => output, released: () => released };
}

describe("lamctl status --watch", () => {
  it("AC-11.9: shows use of processor and memory, and ends with q", async () => {
    const { box, pictures, output, released } = await terminal(["", "", "q"]);
    const { code, stdout } = await box.lam(["status", "--watch"]);
    expect(code).toBe(0);
    expect(stdout).toBe("");
    expect(pictures[0]).toMatch(/SERVICE +STATE +HEALTH +PORTS +CPU +MEMORY +UPTIME/);
    expect(pictures[0]).toMatch(/> a\/main +running +healthy +http:\d+ +- +- +1m/);
    expect(pictures.at(-1)).toMatch(/b\/main +running +healthy +http:\d+ +1\.5% +64 MiB/);
    // The terminal is as it was before.
    expect(output().startsWith("\u001B[?1049h")).toBe(true);
    expect(output().endsWith("\u001B[?25h\u001B[?1049l")).toBe(true);
    expect(released()).toBe(1);
  });

  it("AC-11.9: shows logs, and restarts only the selected instance", async () => {
    const { box, pictures } = await terminal(["down", "l", "l", "r", "", "q"]);
    box.runtime.logLines.set("b/main", [
      {
        service: "b/main",
        stream: "stdout",
        time: "",
        line: "\u001B[31mhello\u001B[0m from b\u0007",
      },
    ]);
    box.runtime.calls.length = 0;
    const a = box.runtime.get("a/main").containerId;
    expect((await box.lam(["status", "-w"])).code).toBe(0);
    expect(pictures.some((text) => /> b\/main/.test(text))).toBe(true);
    expect(pictures.some((text) => text.startsWith("Logs of b/main\nhello from b\n"))).toBe(true);
    expect(pictures.at(-1)).toContain("restarted b");
    expect(box.runtime.calls.filter((call) => /^(stop|remove|create)/.test(call))).toEqual([
      expect.stringMatching(/^stop b\/main/),
      expect.stringMatching(/^remove b\/main/),
      expect.stringMatching(/^create b\/main/),
    ]);
    expect(box.runtime.get("a/main").containerId).toBe(a);
    expect(await readdir(join(box.dir, ".lam"))).not.toContain("lock");
  });

  it("AC-11.9: Ctrl-C during a restart leaves no lock behind", async () => {
    const { box } = await terminal(["r"]);
    let interrupt: () => void = () => undefined;
    const { keys } = box.services;
    box.services.keys = (onKey) => {
      interrupt = () => onKey("ctrl-c");
      return keys!(onKey);
    };
    box.runtime.onStart = () => interrupt();
    expect((await box.lam(["status", "-w"])).code).toBe(0);
    expect(await readdir(join(box.dir, ".lam"))).not.toContain("lock");
    box.runtime.onStart = () => undefined;
    await box.ok("up");
  });

  it("keeps running when a command fails or Docker is gone", async () => {
    const { box, pictures } = await terminal(["r", "", "q"]);
    box.runtime.onStart = () => {
      throw new Error("no space left");
    };
    await box.lam(["status", "-w"]).catch(() => undefined);
    expect(pictures.length).toBeGreaterThan(1);
  });

  it.each([[[]], [["--json"]]])("AC-11.9: prints tables without a terminal %j", async (flags) => {
    const { box } = await terminal([]);
    if (flags.length === 0) delete box.services.screen;
    const stop = new AbortController();
    let count = 0;
    box.services.wait = (ms) => {
      expect(ms).toBe(5000);
      if (++count === 2) stop.abort();
      return Promise.resolve();
    };
    const { code, stdout } = await box.lam(["status", "--watch", ...flags], box.dir, stop.signal);
    expect(code).toBe(130);
    expect(stdout).not.toContain("\u001B");
    if (flags.length === 0) return expect(stdout.match(/^SERVICE/gm)).toHaveLength(2);
    const lines = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as object);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      project: { name: "shop" },
      services: [{ service: "a/main", cpuPercent: 1.5, memoryBytes: 67_108_864 }, {}],
    });
  });
});

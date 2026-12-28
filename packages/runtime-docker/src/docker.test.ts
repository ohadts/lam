import { expect, it } from "vitest";
import { dockerCandidates, isEngineDown, notRunning } from "./docker.js";
import { TarReader, localName, repositoryOf } from "./images.js";
import { DockerRuntime, parseStats } from "./runtime.js";

it.each([
  ["win32", "docs.docker.com/desktop"],
  ["darwin", "OrbStack or Colima"],
  ["linux", "docs.docker.com/engine/install"],
] as const)(
  "AC-03.11: without Docker on %s, exits 4 and says how to install it",
  async (platform, hint) => {
    const tried: string[] = [];
    const runtime = new DockerRuntime({
      env: { PATH: "", ProgramFiles: "C:\\Program Files", HOME: "/home/me" },
      platform,
      imageCacheDir: "unused",
      exists: (path) => {
        tried.push(path);
        return false;
      },
    });
    await expect(runtime.detect()).rejects.toMatchObject({
      code: "LAM_E_RUNTIME_UNAVAILABLE",
      exitCode: 4,
      hint: expect.stringContaining(hint) as string,
    });
    expect(new Set(tried)).toEqual(
      new Set(
        dockerCandidates({
          env: { ProgramFiles: "C:\\Program Files", HOME: "/home/me" },
          platform,
        }),
      ),
    );
  },
);

it.each([
  ["win32", "start Docker Desktop"],
  ["darwin", "colima start"],
  ["linux", "sudo systemctl start docker"],
] as const)("AC-03.11: says how to start Docker on %s", (platform, hint) => {
  expect(notRunning(platform)).toMatchObject({
    exitCode: 4,
    hint: expect.stringContaining(hint) as string,
  });
});

it("recognises an engine that does not run", () => {
  for (const text of [
    "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
    "error during connect: open //./pipe/dockerDesktopLinuxEngine: The system cannot find the file",
  ]) {
    expect(isEngineDown(text)).toBe(true);
  }
  expect(isEngineDown("Error: No such container: x")).toBe(false);
});

it("reads what docker stats prints", () => {
  const line = (CPUPerc: string, MemUsage: string): string =>
    JSON.stringify({ ID: "abc", CPUPerc, MemUsage });
  expect(parseStats(line("0.02%", "40.5MiB / 15.5GiB"))).toEqual([
    ["abc", { cpuPercent: 0.02, memoryBytes: 40.5 * 1024 ** 2 }],
  ]);
  expect(parseStats(line("250.10%", "1.5GiB / 2GiB"))[0]![1]).toEqual({
    cpuPercent: 250.1,
    memoryBytes: 1.5 * 1024 ** 3,
  });
  expect(parseStats(line("--", "-- / --"))).toEqual([]);
});

it("names images without tag and digest", () => {
  expect(repositoryOf("postgres:16")).toBe("postgres");
  expect(repositoryOf("localhost:5000/a/b")).toBe("localhost:5000/a/b");
  expect(repositoryOf("localhost:5000/a/b:1@sha256:ab")).toBe("localhost:5000/a/b");
  expect(localName("localhost:5000/a/b:1", "sha256:ab")).toBe("lam.local/localhost-5000/a/b:ab");
});

it("finds one file in a tar stream, however it is cut", () => {
  const entry = (name: string, content: string) => {
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(content.length.toString(8).padStart(11, "0"), 124);
    const body = Buffer.alloc(Math.ceil(content.length / 512) * 512);
    body.write(content);
    return Buffer.concat([header, body]);
  };
  const tar = Buffer.concat([
    entry("layer", "x".repeat(1300)),
    entry("manifest.json", "[1]"),
    entry("z", ""),
  ]);
  for (const size of [1, 100, 512, 700, 5000]) {
    const reader = new TarReader("manifest.json");
    let found: string | undefined;
    for (let at = 0; at < tar.length; at += size)
      found ??= reader.push(tar.subarray(at, at + size));
    expect(found).toBe("[1]");
  }
});

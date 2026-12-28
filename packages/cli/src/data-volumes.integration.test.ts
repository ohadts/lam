import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { expect, it } from "vitest";
import { dockerProject, statusOf } from "./docker-sandbox.test-support.js";
import type { Sandbox } from "./sandbox.test-support.js";

const REDIS =
  "assets:\n  cache: { use: redis, ports: { redis: 18304 }, with: { persistence: aof }, seed: { commands: ./seed.redis } }\n";

async function inContainer(box: Sandbox, service: string, ...command: string[]): Promise<string> {
  const id = (await statusOf(box))[service]!.containerId!;
  return (await execa("docker", ["exec", id, ...command])).stdout;
}

const redis = (box: Sandbox, ...command: string[]) =>
  inContainer(box, "cache/main", "redis-cli", ...command);

async function seededRedis(): Promise<Sandbox> {
  const box = await dockerProject(REDIS);
  await box.write("seed.redis", "SET greeting seeded\nINCR runs\n");
  await box.ok("up");
  expect(await redis(box, "GET", "greeting")).toBe("seeded");
  return box;
}

describeDocker("data in volumes", () => {
  it("AC-06.3: a snapshot of redis brings the data back", async () => {
    const box = await seededRedis();
    await redis(box, "SET", "mine", "kept");
    await box.ok("snapshot", "cache", "good");
    await redis(box, "FLUSHALL");
    await box.ok("restore", "cache", "good", "-y");
    expect(await redis(box, "GET", "mine")).toBe("kept");
    expect(await redis(box, "GET", "runs")).toBe("1");
    // A second restore from the same snapshot works as well, and nothing is seeded again.
    await redis(box, "DEL", "mine");
    await box.ok("restore", "cache", "good", "-y");
    await box.ok("up");
    expect(await redis(box, "GET", "mine")).toBe("kept");
    expect(await redis(box, "GET", "runs")).toBe("1");
  });

  it("AC-06.16: data without a record is used, but never seeded by itself", async () => {
    const box = await seededRedis();
    await redis(box, "SET", "greeting", "mine");
    await rm(join(box.dir, ".lam"), { recursive: true });
    expect((await box.ok("up")).stderr).toContain("it is not known whether its seed ran");
    expect(await redis(box, "GET", "greeting")).toBe("mine");

    expect((await box.lam(["seed", "--force", "--mark-seeded"])).code).toBe(2);
    await box.ok("seed", "--mark-seeded");
    expect((await box.ok("up")).stderr).not.toContain("not known");
    expect(await redis(box, "GET", "greeting")).toBe("mine");
    expect(await redis(box, "GET", "runs")).toBe("1");
    const { instances, volumes } = JSON.parse(await box.read(".lam/state.json")) as {
      instances: Record<string, { seed: object; seedHash: string }>;
      volumes: Record<string, { name: string }>;
    };
    const { stdout: id } = await execa("docker", [
      "volume",
      "inspect",
      "--format",
      '{{index .Labels "dev.lam.volume-id"}}',
      volumes["cache/data"]!.name,
    ]);
    expect(instances.cache!.seed).toMatchObject({ status: "acknowledged", volumes: { data: id } });
    expect(instances.cache!.seedHash).toMatch(/^sha256:/);

    await box.ok("down", "--volumes", "-y");
    const missing = await box.lam(["seed", "--mark-seeded"]);
    expect(missing.code).toBe(7);
    expect(missing.stderr).toContain("there is no data to mark as seeded");
  });
});

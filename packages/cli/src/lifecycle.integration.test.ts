import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  buildStandalone,
  dockerProject,
  lamProcess,
  removeStandalone,
  statusOf,
} from "./docker-sandbox.test-support.js";

const PROJECT = `assets:
  db: { use: postgres@16, ports: { postgres: 15432 } }
  cache: { use: redis, ports: { redis: 16379 } }
`;

describeDocker("lamctl with postgres and redis", () => {
  let bundle: string;
  beforeAll(async () => {
    bundle = await buildStandalone();
  });
  afterAll(() => removeStandalone(bundle));

  it("AC-03.4, AC-03.5, AC-03.6, AC-03.8, AC-03.9, AC-03.13: the whole life of a project", async () => {
    const box = await dockerProject(PROJECT);
    // No install first: up writes the lock itself.
    await box.ok("up");
    expect(await box.read("lam.lock")).toContain("sha256:");
    expect(await box.read(".lam/compose.yaml")).toMatch(/image: "postgres@sha256:\w{64}"/);
    expect(await box.read(".lam/compose.yaml")).toContain('pull_policy: "never"');
    const first = await statusOf(box);
    expect(first).toMatchObject({
      "db/main": { health: "healthy" },
      "cache/main": { health: "healthy" },
    });

    const started = performance.now();
    await box.ok("up");
    const elapsed = performance.now() - started;
    // The limit applies to the reference Linux runner. Docker's CLI is slower elsewhere.
    expect(elapsed).toBeLessThan(process.platform === "linux" ? 1_000 : 4_000);
    expect(await statusOf(box)).toEqual(first);

    const sql = (text: string) =>
      lamProcess(bundle, box, "exec", "db", "--", "psql", "-U", "lam", "-tAc", text);
    const select = await lamProcess(
      bundle,
      box,
      "exec",
      "db",
      "--",
      "psql",
      "-U",
      "lam",
      "-c",
      "select 1",
    );
    expect(select).toMatchObject({
      exitCode: 0,
      stdout: expect.stringMatching(/^ +1$/m) as string,
    });
    expect((await sql("select nonsense")).exitCode).toBe(1);
    await sql("create table t as select 42 as answer");

    await box.write(
      "lam.yaml",
      (await box.read("lam.yaml")).replace("use: redis,", "use: redis, with: { password: other },"),
    );
    await box.ok("up");
    const changed = await statusOf(box);
    expect(changed["db/main"]!.containerId).toBe(first["db/main"]!.containerId);
    expect(changed["cache/main"]!.containerId).not.toBe(first["cache/main"]!.containerId);

    await box.ok("down");
    expect(Object.values(await statusOf(box)).map(({ state }) => state)).toEqual([
      "missing",
      "missing",
    ]);
    await box.ok("up", "db");
    expect((await sql("select answer from t")).stdout.trim()).toBe("42");

    await box.ok("down", "--volumes", "-y");
    const { projectId } = JSON.parse(await box.read(".lam/state.json")) as { projectId: string };
    const filter = `label=dev.lam.project=${projectId}`;
    for (const kind of ["volume", "network"]) {
      expect((await execa("docker", [kind, "ls", "-q", "--filter", filter])).stdout).toBe("");
    }
  });

  it("AC-03.26: a moved project keeps its data, and a clone at the old place gets its own", async () => {
    const box = await dockerProject("assets:\n  db: { use: postgres@16 }\n");
    await box.ok("up");
    const moved = join(box.root, "moved");
    const sql = (text: string, cwd: string) =>
      lamProcess(
        bundle,
        Object.assign(Object.create(box) as typeof box, { dir: cwd }),
        "exec",
        "db",
        "--",
        "psql",
        "-U",
        "lam",
        "-tAc",
        text,
      );
    await sql("create table t as select 7 as answer", box.dir);
    // The mounted script keeps the folder busy on Windows until the container is gone.
    if (process.platform === "win32") await box.ok("down");
    await rename(box.dir, moved);
    expect((await box.lam(["up"], moved)).code).toBe(0);
    expect((await sql("select answer from t", moved)).stdout.trim()).toBe("7");

    await rm(join(moved, ".lam"), { recursive: true });
    expect((await box.lam(["up"], moved)).code).toBe(0);
    expect((await sql("select answer from t", moved)).stdout.trim()).toBe("7");
    expect(Object.keys(await statusOf(box, moved))).toEqual(["db/main"]);

    await mkdir(box.dir);
    await box.write("lam.yaml", await readFile(join(moved, "lam.yaml"), "utf8"));
    await box.ok("up");
    expect((await sql("select answer from t", box.dir)).exitCode).toBe(1);
    expect((await sql("select answer from t", moved)).stdout.trim()).toBe("7");
    const cleaned = await box.lam(["clean", "--json", "-y"], moved);
    expect(cleaned.stdout).not.toContain("-db-main");
    await box.lam(["down", "--volumes", "-y"], moved);
  });
});

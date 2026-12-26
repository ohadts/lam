import { readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type ProjectsRegistry,
  StateFileSchema,
  StateStore,
  canonicalPath,
  identifyProject,
  loadProjectsRegistry,
  releaseHeldLocks,
  withProjectLock,
  writeFileAtomic,
} from "../index.js";
import { tempDir, writeFiles } from "../test-support.js";

const state = (projectId: string, projectPath: string) =>
  StateFileSchema.parse({ stateVersion: 1, projectId, projectPath });

describe("state file", () => {
  it.each([
    ["damaged", '{ "stateVersion": 1, "proj'],
    ["newer", '{ "stateVersion": 99 }'],
    ["empty", ""],
  ])("AC-02.21: a %s file is backed up exactly once", async (_, text) => {
    const dir = await writeFiles(await tempDir(), { ".lam/state.json": text });
    const store = new StateStore(dir);

    expect((await store.inspect()).status).toMatch(/corrupt|unsupported/);
    expect(await readdir(store.dir)).toEqual(["state.json"]);
    expect(await readFile(store.path, "utf8")).toBe(text);

    expect((await store.recover()).notice).toContain("state.json.bak-");
    expect(await store.recover()).toEqual({});
    await store.write(state("shop-1", dir));
    expect((await store.recover()).state?.projectId).toBe("shop-1");
    const backups = (await readdir(store.dir)).filter((name) => name.includes(".bak-"));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(store.dir, backups[0]!), "utf8")).toBe(text);
  });

  it("keeps fields it does not know", async () => {
    const store = new StateStore(await tempDir());
    await store.write({ ...state("shop-1", "/x"), future: { a: 1 } });
    expect((await store.recover()).state).toMatchObject({ future: { a: 1 } });
  });

  it.skipIf(process.platform === "win32")("is accessible to its owner only", async () => {
    const store = new StateStore(await tempDir());
    await store.write(state("shop-1", "/x"));
    expect((await stat(store.dir)).mode & 0o777).toBe(0o700);
  });

  it("retries a rename that an antivirus blocks, and leaves nothing behind", async () => {
    const dir = await tempDir();
    let attempts = 0;
    const flaky = (fail: number, code: string) => async (from: string, to: string) => {
      if (attempts++ < fail) throw Object.assign(new Error(code), { code });
      await rename(from, to);
    };
    const path = join(dir, "file");
    await writeFileAtomic(path, "new", { rename: flaky(2, "EPERM") as typeof rename });
    expect([attempts, await readFile(path, "utf8")]).toEqual([3, "new"]);
    await expect(
      writeFileAtomic(path, "bad", { rename: flaky(99, "EIO") as typeof rename }),
    ).rejects.toThrow("EIO");
    expect(await readFile(path, "utf8")).toBe("new");
    expect(await readdir(dir)).toEqual(["file"]);
  });
});

describe("project lock", () => {
  it("AC-12.12: deletes what a process that is gone left under a temporary name", async () => {
    const dir = await tempDir();
    const gone = "999999999-0123abcd.tmp";
    const own = `${process.pid}-0123abcd.tmp`;
    await writeFiles(dir, {
      [`.env.lam.${gone}`]: "PASSWORD=x",
      [`.lam/snapshots/db/x.content.${gone}/data.tar`]: "data",
      [`.lam/state.json.${own}`]: "being written",
      "notes.tmp": "mine",
      [`src/a.${gone}`]: "not looked at",
    });
    await withProjectLock(dir, () => Promise.resolve());
    const files = (await readdir(dir, { recursive: true })).map((path) =>
      path.replaceAll("\\", "/"),
    );
    expect(files.filter((path) => path.endsWith(".tmp")).sort()).toEqual([
      `.lam/state.json.${own}`,
      "notes.tmp",
      `src/a.${gone}`,
    ]);
    expect(files).toContain(".lam/snapshots/db");
  });

  const isRunning = (pid: number) => pid === 1;

  it("AC-02.10, AC-02.21: refuses while a live process holds it", async () => {
    const dir = await writeFiles(await tempDir(), { ".lam/lock.pid": "1\n" });
    let ran = false;
    const attempt = withProjectLock(dir, () => Promise.resolve((ran = true)), { isRunning });
    await expect(attempt).rejects.toMatchObject({ code: "LAM_E_LOCKED", exitCode: 7 });
    expect(ran).toBe(false);
    expect(await readFile(join(dir, ".lam/lock.pid"), "utf8")).toBe("1\n");
  });

  it("AC-02.21: replaces the lock of a process that is gone, and releases its own", async () => {
    const dir = await writeFiles(await tempDir(), {
      ".lam/lock.pid": "2\n",
      ".lam/lock.pid.recover": "3\n",
    });
    const seen = await withProjectLock(dir, () => readFile(join(dir, ".lam/lock.pid"), "utf8"), {
      isRunning,
    });
    expect(seen).toBe(`${process.pid}\n`);
    expect(await readdir(join(dir, ".lam"))).toEqual([]);
  });

  it("releases after a failure and when the process is interrupted", async () => {
    const dir = await tempDir();
    await expect(withProjectLock(dir, () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    await withProjectLock(dir, async () => {
      releaseHeldLocks();
      expect(await readdir(join(dir, ".lam"))).toEqual([]);
    });
  });

  it("lets one of several simultaneous processes through", async () => {
    const dir = await writeFiles(await tempDir(), { ".lam/lock.pid": "2\n" });
    let active = 0;
    let most = 0;
    const attempts = Array.from({ length: 8 }, () =>
      withProjectLock(
        dir,
        async () => {
          most = Math.max(most, ++active);
          await new Promise((done) => setTimeout(done, 20));
          active--;
        },
        { isRunning: (pid) => pid === process.pid },
      ),
    );
    const results = await Promise.allSettled(attempts);
    expect(results.some((result) => result.status === "fulfilled")).toBe(true);
    expect(most).toBe(1);
  });
});

describe("AC-02.22: project identity", () => {
  const empty: ProjectsRegistry = { projectsVersion: 1, projects: {} };
  const identify = async (dir: string, registry = empty) => {
    const inspection = await new StateStore(dir).inspect();
    const known = inspection.status === "ok" ? inspection.state : undefined;
    return identifyProject({ dir, name: "shop", state: known, registry });
  };
  const project = async () => {
    const root = await tempDir();
    const dir = await writeFiles(join(root, "a"), { "lam.yaml": "lamVersion: 1\nname: shop\n" });
    const { state: first } = await identify(dir);
    await new StateStore(dir).write({ ...first, ports: { "db.sql": 20001 } });
    return { root, dir, id: first.projectId };
  };

  it("a moved project keeps its ID and state", async () => {
    const { root, dir, id } = await project();
    await rename(dir, join(root, "b"));
    const moved = await identify(join(root, "b"));
    expect(moved.state).toMatchObject({
      projectId: id,
      projectPath: await canonicalPath(join(root, "b")),
      ports: { "db.sql": 20001 },
    });
    expect(moved.notice).toContain("moved");
  });

  it("a copy gets a new ID and fresh state, and the original is unaffected", async () => {
    const { root, dir, id } = await project();
    for (const file of ["lam.yaml", ".lam/state.json"]) {
      await writeFiles(join(root, "b"), { [file]: await readFile(join(dir, file)) });
    }
    const copy = await identify(join(root, "b"));
    expect(copy.state.projectId).not.toBe(id);
    expect(copy.state.ports).toEqual({});
    expect(copy.notice).toContain("copy");
    expect((await identify(dir)).state.projectId).toBe(id);
  });

  it("deleting .lam at the same path gives the same ID", async () => {
    const { dir, id } = await project();
    await rm(join(dir, ".lam"), { recursive: true });
    expect((await identify(dir)).state.projectId).toBe(id);
  });

  it("uses projects.json to recover a moved project and to protect a vacated path", async () => {
    const { root, dir, id } = await project();
    const target = join(root, "b");
    await rename(dir, target);
    const path = await canonicalPath(target);
    const registry: ProjectsRegistry = { projectsVersion: 1, projects: { [id]: { path } } };
    await writeFiles(dir, { "lam.yaml": "lamVersion: 1\nname: shop\n" });
    expect((await identify(dir, registry)).state.projectId).not.toBe(id);
    await rm(join(target, ".lam"), { recursive: true });
    expect((await identify(target, registry)).state.projectId).toBe(id);
  });

  it("treats a damaged projects.json as empty without touching it", async () => {
    const home = await tempDir();
    await writeFile(join(home, "projects.json"), "{");
    expect(await loadProjectsRegistry(home)).toEqual(empty);
    expect(await readFile(join(home, "projects.json"), "utf8")).toBe("{");
  });
});

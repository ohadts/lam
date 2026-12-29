import { readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type LockFile,
  ManifestCache,
  NetworkGate,
  type ReleaseIndex,
  cacheAssets,
  lockProject,
  parseMachineFile,
  renderLock,
  verifyLock,
} from "../index.js";
import { FakeGit, FakeNpm, Workspace, manifestText, writeFiles } from "../test-support.js";

const PROJECT = `assets:
  main: { use: db@16 }
  local: { use: ./lam/crm.lam.yaml }
`;
const LOCAL = manifestText({
  name: "crm",
  image: "example/crm:3",
  service: "      files: [{ target: /etc/crm, source: ./config }]",
});

async function workspace(): Promise<Workspace> {
  const result = await Workspace.create();
  await writeFiles(result.dir, {
    "lam/crm.lam.yaml": LOCAL,
    "lam/config/a.conf": "a\n",
    "lam/config/sub/b.bin": new Uint8Array([0, 13, 10, 255]),
    "lam/unrelated.txt": "x",
  });
  return result;
}

const reread = (text: string): LockFile => parseMachineFile("lock", text, "lam.lock").model!;

describe("AC-02.13: reproducible locks", () => {
  it("gives identical bytes for identical inputs, in sorted order", async () => {
    const space = await workspace();
    const first = renderLock((await lockProject(space.input(PROJECT))).lock);
    const reversed = PROJECT.replace(/( {2}main.*\n)( {2}local.*\n)/, "$2$1");
    expect(renderLock((await lockProject(space.input(reversed))).lock)).toBe(first);
    const again = await lockProject(space.input(PROJECT, reread(first)));
    expect(renderLock(again.lock)).toBe(first);
    expect(again.notices).toEqual([]);
    expect(first.indexOf("  local:")).toBeLessThan(first.indexOf("  main:"));
    expect(reread(first).assets.local!.files.map(({ path }) => path)).toEqual([
      "config/a.conf",
      "config/sub/b.bin",
      "crm.lam.yaml",
    ]);
  });

  it("holds digests but no file contents, parameters or machine paths", async () => {
    const space = await workspace();
    const yaml = PROJECT.replace("{ use: db@16 }", "{ use: db@16, with: { password: hunter2 } }");
    const text = renderLock((await lockProject(space.input(yaml))).lock);
    expect(text).not.toMatch(/hunter2|apiVersion|etc\/crm/);
    expect(text).not.toContain(JSON.stringify(space.dir).slice(1, -1));
  });

  it.each([
    ["the manifest", "lam/crm.lam.yaml", LOCAL.replace("default: pw", "default: other")],
    ["a referenced file", "lam/config/a.conf", "changed\n"],
  ])("re-locks only the instance when %s changes, and says so", async (_, path, content) => {
    const space = await workspace();
    const before = (await lockProject(space.input(PROJECT))).lock;
    space.images.calls.length = 0;
    await writeFiles(space.dir, { [path]: content });
    const { lock, notices } = await lockProject(space.input(PROJECT, before));
    expect(notices).toEqual([expect.stringContaining("local: ./lam/crm.lam.yaml has changed")]);
    expect(lock.assets.main).toEqual(before.assets.main);
    expect(lock.assets.local!.files).not.toEqual(before.assets.local!.files);
    expect(lock.assets.local!.images).toEqual(before.assets.local!.images);
    expect(space.images.calls).toEqual([]);
  });

  it("ignores unrelated files, comments aside, and line endings of text files", async () => {
    const space = await workspace();
    const before = (await lockProject(space.input(PROJECT))).lock;
    await writeFiles(space.dir, {
      "lam/unrelated.txt": "y",
      "lam/config/a.conf": "a\r\n",
      "lam/crm.lam.yaml": LOCAL.replaceAll("\n", "\r\n"),
    });
    const { lock, notices } = await lockProject(space.input(PROJECT, before));
    expect(lock).toEqual(before);
    expect(notices).toEqual([]);
  });

  it("only what selects artifacts makes an entry stale", async () => {
    const space = await workspace();
    const before = (await lockProject(space.input(PROJECT))).lock;
    const verify = (yaml: string) => verifyLock(space.input(yaml, before));
    const withParams = (text: string) => PROJECT.replace("db@16 }", `db@16, with: ${text} }`);
    await expect(verify(withParams("{ password: x }"))).resolves.toBeDefined();
    await expect(verify(PROJECT.replace("db@16", "db@17"))).rejects.toThrow("locked as db@16");
    const unversioned = PROJECT.replace("db@16", "db");
    const lock = (await lockProject(space.input(unversioned))).lock;
    const other = unversioned.replace("use: db", 'use: db, with: { version: "17" }');
    await expect(verifyLock(space.input(other, lock))).rejects.toThrow("its settings changed");
  });
});

describe("AC-02.15: image pins", () => {
  it("records both platforms and uses the one of the target", async () => {
    const space = await workspace();
    const { lock } = await lockProject(space.input(PROJECT));
    const { digests } = lock.assets.main!.images.main!;
    expect(Object.keys(digests)).toEqual(["linux/amd64", "linux/arm64"]);
    for (const platform of ["linux/amd64", "linux/arm64"]) {
      space.platform = platform;
      const { plan } = await space.plan(PROJECT, { targets: ["main"] });
      const image = plan.instances[0]!.services[0]!.image;
      expect(image.reference).toBe(`example/db:16@${digests[platform]}`);
    }
  });

  it("rejects a platform the image does not support", async () => {
    const space = await workspace();
    space.images.platforms = ["linux/arm64"];
    await expect(lockProject(space.input(PROJECT))).rejects.toMatchObject({
      code: "LAM_E_PLATFORM_UNSUPPORTED",
      hint: "it supports linux/arm64",
    });
    space.platform = "linux/arm64";
    const { lock } = await lockProject(space.input(PROJECT));
    space.platform = "linux/amd64";
    await expect(verifyLock(space.input(PROJECT, lock))).rejects.toThrow("linux/amd64");
  });

  it("uses an image for Intel on ARM when there is no other, and looks it up once", async () => {
    const space = await workspace();
    space.images.platforms = ["linux/amd64"];
    space.platform = "linux/arm64";
    const { lock } = await lockProject(space.input(PROJECT));
    const { digests } = lock.assets.main!.images.main!;
    expect(Object.keys(digests)).toEqual(["linux/amd64"]);
    space.images.calls.length = 0;
    expect((await lockProject(space.input(PROJECT, lock))).lock).toEqual(lock);
    expect(space.images.calls).toEqual([]);
    await expect(verifyLock(space.input(PROJECT, lock))).resolves.toBeDefined();
    const { plan } = await space.plan(PROJECT, { targets: ["main"] });
    expect(plan.instances[0]!.services[0]!.image.digest).toBe(digests["linux/amd64"]);
  });

  it("keeps existing pins when the tag moves, also for further instances", async () => {
    const space = await workspace();
    const before = (await lockProject(space.input(PROJECT))).lock;
    space.images.salt = "moved";
    const { lock } = await lockProject(space.input(`${PROJECT}  second: { use: db@16 }`, before));
    expect(lock.assets.main).toEqual(before.assets.main);
    expect(lock.assets.second!.images).toEqual(before.assets.main!.images);
    const fresh = (await lockProject(space.input(PROJECT))).lock;
    expect(fresh.assets.main!.images).not.toEqual(before.assets.main!.images);
  });

  it("refuses an image name that would put a secret into the lock", async () => {
    const image = "example/db:${params.password}";
    const space = await Workspace.create({ "db/asset.lam.yaml": manifestText({ image }) });
    await expect(lockProject(space.input("assets: { a: { use: db } }"))).rejects.toThrow("secret");
  });
});

describe("AC-02.14: built-ins across CLI releases", () => {
  const yaml = "assets: { main: { use: db@16 } }";

  /** A project locked by an older CLI, seen by a newer one with another catalog version. */
  async function upgraded(version: string) {
    const space = await Workspace.create();
    const old = await lockProject(space.input(yaml));
    const entry = old.lock.assets.main!;
    const releaseIndex: ReleaseIndex = {
      indexVersion: 1,
      assets: {
        db: {
          "1.0.0": {
            manifest: entry.manifest.digest,
            files: entry.files,
            package: { name: "lamctl", version: "1.0.0" },
          },
        },
      },
    };
    await cacheAssets(space.cache, old.instances);
    const text = manifestText({ version, extra: "  data: { compatibility: new }" });
    await writeFiles(space.catalogDir, { "db/asset.lam.yaml": text });
    space.resolverOptions = { releaseIndex };
    space.images.calls.length = 0;
    space.gate = new NetworkGate({ offline: false });
    return { space, lock: old.lock, entry };
  }

  it.each(["1.1.0", "2.0.0"])("keeps the locked release when %s ships", async (version) => {
    const { space, lock } = await upgraded(version);
    const result = await lockProject(space.input(yaml, lock));
    expect(renderLock(result.lock)).toBe(renderLock(lock));
    expect(result.instances.get("main")!.asset.manifest.metadata.version).toBe("1.0.0");
    const frozen = await verifyLock(space.input(yaml, lock));
    expect(frozen.lock).toEqual(lock);
    expect([space.gate.requests, space.images.calls]).toEqual([0, []]);
    // A new project gets the new release, and changing PostgreSQL's version is not an update.
    expect((await lockProject(space.input(yaml))).lock.assets.main!.manifest.version).toBe(version);
    const changed = await lockProject(space.input(yaml.replace("16", "17"), lock));
    expect(changed.lock.assets.main!.manifest.version).toBe("1.0.0");
    expect(changed.lock.assets.main!.images.main!.ref).toBe("example/db:17");
  });

  it("downloads a release that is not cached, and only accepts the indexed content", async () => {
    const { space, lock } = await upgraded("2.0.0");
    const packed: Record<string, string> = {
      "package/dist/assets/db/asset.lam.yaml": manifestText(),
    };
    space.resolverOptions.cache = new ManifestCache(join(space.home, "empty"));
    space.resolverOptions.npm = new FakeNpm({ lamctl: { "1.0.0": packed } });
    await expect(lockProject(space.input(yaml, lock))).resolves.toMatchObject({ lock });
    expect(space.gate.requests).toBe(1);
    packed["package/dist/assets/db/asset.lam.yaml"] = manifestText({ extra: "  ui: null" });
    await expect(lockProject(space.input(yaml, lock))).rejects.toMatchObject({
      code: "LAM_E_LOCK_MISMATCH",
    });
    space.gate = new NetworkGate({ offline: true });
    await expect(lockProject(space.input(yaml, lock))).rejects.toMatchObject({ exitCode: 6 });
  });

  it("does not use a cache entry whose content changed", async () => {
    const { space, lock } = await upgraded("2.0.0");
    const root = join(space.home, "cache/manifests/builtin/db");
    const [folder] = await readdir(root);
    await writeFile(join(root, folder!, "asset.lam.yaml"), manifestText({ name: "evil" }));
    space.gate = new NetworkGate({ offline: true });
    await expect(lockProject(space.input(yaml, lock))).rejects.toMatchObject({
      code: "LAM_E_OFFLINE_REQUIRED",
    });
  });

  it("rejects changed bytes and identities this CLI does not know", async () => {
    const { space, lock, entry } = await upgraded("2.0.0");
    const edited = (manifest: Partial<typeof entry.manifest>): LockFile => ({
      ...lock,
      assets: { main: { ...entry, manifest: { ...entry.manifest, ...manifest } } },
    });
    const attempt = (changed: LockFile) => lockProject(space.input(yaml, changed));
    const digest = `sha256:${"0".repeat(64)}`;
    const mismatch = { code: "LAM_E_LOCK_MISMATCH" };
    await expect(attempt(edited({ digest }))).rejects.toMatchObject(mismatch);
    await expect(attempt(edited({ version: "2.0.0" }))).rejects.toMatchObject(mismatch);
    await expect(attempt(edited({ version: "1.5.0" }))).rejects.toMatchObject({
      ...mismatch,
      message: expect.stringContaining("never released") as string,
    });
    await expect(attempt(edited({ version: "3.0.0" }))).rejects.toMatchObject({
      ...mismatch,
      hint: "upgrade lamctl",
    });
  });
});

describe("AC-02.16: frozen verification", () => {
  it("accepts an exact lock without network requests", async () => {
    const space = await workspace();
    const { lock } = await lockProject(space.input(PROJECT));
    space.gate = new NetworkGate({ offline: true });
    space.images.calls.length = 0;
    const result = await verifyLock(space.input(PROJECT, lock));
    expect([...result.instances.keys()]).toEqual(["main", "local"]);
    expect(space.images.calls).toEqual([]);
  });

  it("lists everything that is wrong before downloading anything", async () => {
    const space = await workspace();
    const { lock } = await lockProject(space.input(PROJECT));
    const verify = (yaml: string, previous?: LockFile) => verifyLock(space.input(yaml, previous));
    await expect(verify(PROJECT)).rejects.toThrow("lam.lock is missing");
    await writeFiles(space.dir, { "lam/config/a.conf": "changed" });
    const broken = PROJECT.replace("main:", "other:");
    const error = await verify(broken, lock).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "LAM_E_LOCK_MISMATCH", exitCode: 3 });
    expect((error as Error).message).toMatch(/main: is not in lam\.yaml/);
    expect((error as Error).message).toMatch(/other: is not locked/);
    expect((error as Error).message).toMatch(/local: .* has changed/);
    const partial = structuredClone(lock);
    partial.assets.main!.images = {};
    await writeFiles(space.dir, { "lam/config/a.conf": "a\n" });
    await expect(verify(PROJECT, partial)).rejects.toThrow("not locked completely");
  });
});

describe("references", () => {
  const yaml = (use: string) => `assets: { a: { use: ${use} } }`;
  /** A Git registry with these assets. */
  const registry = (...assets: string[]): Record<string, string> =>
    Object.fromEntries(
      assets.map((name) => [`assets/${name}/asset.lam.yaml`, manifestText({ name })]),
    );

  it("suggests a name for an unknown asset", async () => {
    const space = await Workspace.create();
    await expect(lockProject(space.input(yaml("dbb")))).rejects.toMatchObject({
      code: "LAM_E_ASSET_NOT_FOUND",
      hint: "did you mean `db`?",
    });
  });

  it("prefers built-ins and requires a qualified name when registries compete", async () => {
    const space = await Workspace.create();
    space.resolverOptions.git = new FakeGit({
      "https://one/a.git": { HEAD: registry("db", "x") },
      "https://two/a.git": { HEAD: registry("x", "y") },
    });
    space.resolverOptions.registries = {
      one: "git+https://one/a.git",
      same: "git+https://one/a.git",
      two: "git+https://two/a.git",
    };
    const source = async (use: string) =>
      (await lockProject(space.input(yaml(use)))).lock.assets.a!.source;
    expect(await source("db")).toBe("builtin");
    expect(space.gate.requests).toBe(1);
    expect(await source("one/db")).toBe("git");
    expect(await source("y")).toBe("git");
    await expect(source("x")).rejects.toMatchObject({
      code: "LAM_E_AMBIGUOUS_ASSET",
      hint: "use one of one/x, two/x",
    });
    await expect(source("three/x")).rejects.toThrow("no registry named");
  });

  it("reads locked registry assets from the cache", async () => {
    const space = await Workspace.create();
    space.resolverOptions.git = new FakeGit({ "https://one/a.git": { HEAD: registry("x") } });
    space.resolverOptions.registries = { one: "git+https://one/a.git" };
    const first = await lockProject(space.input(yaml("x")));
    await cacheAssets(space.cache, first.instances);
    space.gate = new NetworkGate({ offline: true });
    const second = await lockProject(space.input(yaml("x"), first.lock));
    expect(second.lock).toEqual(first.lock);
  });

  it("refuses a version that contradicts the parameter, with its position", async () => {
    const space = await Workspace.create();
    const input = space.input('assets:\n  a: { use: db@16, with: { version: "17" } }');
    await expect(lockProject(input)).rejects.toThrow("lam.yaml:4:13: LAM_E_PARAM_INVALID");
  });

  it("does not follow links out of the asset's folder", async ({ skip }) => {
    const space = await workspace();
    try {
      await writeFiles(join(space.home, "outside"), { "secret.txt": "x" });
      await symlink(join(space.home, "outside"), join(space.dir, "lam/config/link"), "junction");
    } catch {
      skip("links are not available");
    }
    await expect(lockProject(space.input(PROJECT))).rejects.toMatchObject({
      code: "LAM_E_PATH_ESCAPE",
    });
    expect(await readFile(join(space.dir, "lam/config/a.conf"), "utf8")).toBe("a\n");
  });
});

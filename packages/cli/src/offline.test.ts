import { copyFile, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { LamError, MemoryTree } from "@lam/core";
import { fakeImage, saveFakeImage } from "@lam/testkit";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
  type Inventory,
  forge,
  otherComputer,
  pack,
  readLockText,
  unpack,
  useFakeHelper,
} from "./portable.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

const asset = (name: string, extra = "", image = `example/${name}:1`) => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: ${name}, version: 1.0.0 }
spec:
${extra}  services:
    main: { image: "${image}", readiness: { exec: ["true"], interval: 10ms } }
`;
useFakeHelper();

const GENERATOR = "  generator: ./generate.mjs\n";
const REQUIRES = "  requires: [{ as: data, asset: store, autoInstall: true }]\n";

/** A built-in with a generator, a private built-in it needs, and an asset of the project. */
async function project(yaml = ""): Promise<Sandbox> {
  const box = await Sandbox.project(
    `assets: { bus: { use: bus }, api: { use: ./api.lam.yaml }${yaml} }\n`,
  );
  box.services = {
    catalogDir: join(box.root, "catalog"),
    releaseIndex: { indexVersion: 1, assets: {} },
  };
  await box.write("../catalog/store/asset.lam.yaml", asset("store"));
  await box.write("../catalog/bus/asset.lam.yaml", asset("bus", GENERATOR + REQUIRES));
  await box.write(
    "../catalog/bus/generate.mjs",
    "export default () => ({ files: [], env: {} });\n",
  );
  await box.write("api.lam.yaml", asset("api"));
  return box;
}

const pulls = (box: Sandbox) =>
  box.runtime.calls.filter((call) => /^(pull|resolve|manifest)/.test(call)).sort();
/** The command ends because it would need a network. */
async function refused(box: Sandbox, ...args: string[]): Promise<void> {
  const { code, stderr } = await box.lam(args);
  expect(code, stderr).toBe(6);
}
const clear = (box: Sandbox) => box.runtime.calls.splice(0);
const hex = (digest: string) => digest.slice("sha256:".length);
const digestOf = (ref: string, platform = "linux/amd64") => fakeImage(ref, platform).digest;
const archiveOf = (box: Sandbox, ref: string) =>
  join(box.root, "home", "cache", "images", `${hex(digestOf(ref))}.tar`);

describe("lamctl pull", () => {
  it("AC-09.3: gets everything once, and afterwards up needs no network", async () => {
    const box = await project();
    const missing = await box.lam(["up", "--offline"]);
    expect(missing).toMatchObject({ code: 6 });
    await box.ok("pull");
    expect(pulls(box).filter((call) => call.startsWith("pull"))).toEqual([
      "pull busybox:1.37",
      "pull example/api:1",
      "pull example/bus:1",
      "pull example/store:1",
    ]);
    clear(box);
    await box.ok("pull");
    for (const args of [["up"], ["up", "--offline"], ["down"]]) await box.ok(...args);
    box.env.LAM_OFFLINE = "1";
    await box.ok("up");
    await box.ok("pull");
    expect(pulls(box)).toEqual([]);
  });

  it("AC-09.3: offline, a missing image ends the command at once and is named", async () => {
    const box = await project();
    await box.ok("pull");
    box.runtime.localImages.delete(`example/bus:1@${digestOf("example/bus:1")}`);
    clear(box);
    const reached: string[] = [];
    box.services.reachable = (host) => Promise.resolve(reached.push(host) > 0);
    const started = Date.now();
    const { code, stderr } = await box.lam(["up", "--offline"]);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(code, stderr).toBe(6);
    expect(stderr).toContain("LAM_E_OFFLINE_REQUIRED: cannot pull the image example/bus:1");
    expect(stderr).toContain("hint: run lamctl pull while online");
    // AC-09.10: whichever way somebody asked for it, nothing outside is touched.
    box.env.LAM_OFFLINE = "true";
    await refused(box, "up");
    delete box.env.LAM_OFFLINE;
    await box.write("../home/config.yaml", "settings: { offline: true }\n");
    await refused(box, "up");
    await box.write("../home/config.yaml", "");
    await box.write("lam.yaml", `${await box.read("lam.yaml")}settings: { offline: true }\n`);
    await refused(box, "up");
    expect([...reached, ...pulls(box)]).toEqual([]);
  });

  it("AC-09.4: without a network, a missing image does not make lamctl hang", async () => {
    const box = await project();
    await box.ok("pull");
    box.runtime.localImages.clear();
    box.services.reachable = () => Promise.resolve(false);
    // Docker waits much longer than anybody wants to.
    box.runtime.onPull = (_ref, signal) =>
      new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(new Error("cancelled")));
      });
    const started = Date.now();
    const hanging = await box.lam(["up"]);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(hanging.code).toBe(6);
    expect(hanging.stderr).toMatch(/cannot pull the image example\/\w+:1: \S+ cannot be reached/);
    expect(hanging.stderr).toContain("run lamctl pull while online");

    box.runtime.onPull = () => {
      throw new LamError("LAM_E_FETCH_FAILED", "no such host");
    };
    await refused(box, "up");
    box.services.reachable = () => Promise.resolve(true);
    expect((await box.lam(["up"])).stderr).toContain("LAM_E_FETCH_FAILED: no such host");
  });

  it("AC-09.12: offline, nothing asks a registry for assets", async () => {
    const box = await project();
    let asked = 0;
    box.services.git = () => ({
      sync: () => Promise.reject(new Error(`request ${++asked}`)),
      refs: () => Promise.resolve(undefined),
      commit: () => Promise.resolve(undefined),
      tree: () => new MemoryTree(new Map()),
    });
    await box.write(
      "lam.yaml",
      "lamVersion: 1\nname: probe\nregistries: { team: git+https://example.com/team.git }\nassets: { queue: { use: team/queue } }\n",
    );
    for (const args of [
      ["install"],
      ["up"],
      ["pull"],
      ["bundle"],
      ["update"],
      ["registry", "sync"],
    ]) {
      const { code, stderr } = await box.lam([...args, "--offline"]);
      expect(stderr, args[0]).toMatch(/LAM_E_(OFFLINE_REQUIRED|LOCK)/);
      expect([3, 6], args[0]).toContain(code);
    }
    await refused(box, "install", "--offline");
    expect(asked).toBe(0);
    await box.lam(["install"]);
    expect(asked).toBe(1);
  });

  it("prepares a Mac with an image that only exists for Intel, and says so", async () => {
    const box = await project();
    box.runtime.platform = "linux/arm64";
    await box.write("api.lam.yaml", asset("api", "  platforms: [linux/amd64]\n"));
    expect((await box.ok("install")).stderr).toContain(
      "do not exist for linux/arm64, which is slower: api (example/api:1)",
    );
    await box.ok("pull");
    clear(box);
    await box.ok("up", "--offline");
    expect(pulls(box)).toEqual([]);
    expect([...box.runtime.usedImages.values()]).toContain(
      `example/api:1@${digestOf("example/api:1")}`,
    );
    const doctor = await box.lam(["doctor", "--json"]);
    const { checks } = JSON.parse(doctor.stdout) as { checks: { id: string; status: string }[] };
    expect(checks.filter(({ status }) => status !== "pass").map(({ id }) => id)).toEqual([
      "emulation",
    ]);
  });

  it("AC-09.9: gets images for both processors, and names what does not exist", async () => {
    const box = await project();
    await box.write("api.lam.yaml", asset("api", "  platforms: [linux/amd64]\n"));
    const { stdout, stderr } = await box.ok("pull", "--all-platforms", "--json");
    const result = JSON.parse(stdout) as {
      platforms: string[];
      images: unknown[];
      unsupported: unknown;
    };
    expect(result.platforms).toEqual(["linux/amd64", "linux/arm64"]);
    expect(result.images).toHaveLength(7);
    expect(result.unsupported).toEqual([
      { instance: "api", image: "example/api:1", platform: "linux/arm64" },
    ]);
    expect(stderr).toContain(
      "api: example/api:1 does not exist for linux/arm64; Docker emulates it there",
    );
    for (const ref of ["busybox:1.37", "example/bus:1", "example/store:1"]) {
      for (const platform of ["linux/amd64", "linux/arm64"]) {
        expect(box.runtime.localImages).toContain(`${ref}@${digestOf(ref, platform)}`);
      }
    }
  });
});

describe("AC-09.10: lamctl cache", () => {
  /** Two projects on one computer that share an image. */
  async function twoProjects(): Promise<{ box: Sandbox; second: string }> {
    const box = await project();
    const second = join(box.root, "second");
    await box.write(
      "../second/lam.yaml",
      "lamVersion: 1\nname: second\nassets: { store: { use: store }, own: { use: ./own.lam.yaml } }\n",
    );
    await box.write("../second/own.lam.yaml", asset("own"));
    return { box, second };
  }

  it("counts a project once when it is reached through a link", async () => {
    const { box } = await twoProjects();
    await box.ok("cache", "save");
    const link = join(box.root, "link");
    await symlink(box.dir, link, "junction");
    const { stdout } = await box.lam(["cache", "ls", "--json"], link);
    const { images } = JSON.parse(stdout) as { images: { image: string; usedBy: string[] }[] };
    expect(images.find(({ image }) => image === "example/api:1")?.usedBy).toHaveLength(1);
  });

  it("saves, lists, loads and prunes for all known projects", async () => {
    const { box, second } = await twoProjects();
    await box.ok("cache", "save");
    expect((await box.lam(["cache", "save"], second)).code).toBe(0);
    const { stdout } = await box.ok("cache", "ls", "--json");
    const { images } = JSON.parse(stdout) as { images: { image: string; usedBy: string[] }[] };
    expect(Object.fromEntries(images.map(({ image, usedBy }) => [image, usedBy.length]))).toEqual({
      "busybox:1.37": 0,
      "example/api:1": 1,
      "example/bus:1": 1,
      "example/own:1": 1,
      "example/store:1": 2,
    });
    expect((await box.ok("cache", "prune")).stdout).toContain("Nothing to remove");

    // Another Docker without any image: the archives bring back images and what identifies them.
    box.runtime.localImages.clear();
    box.runtime.manifests.clear();
    clear(box);
    await box.ok("cache", "load", "--offline");
    await box.ok("up", "--offline");
    expect(pulls(box)).toEqual([]);

    // Only what the project that is gone used alone.
    await rm(box.dir, { recursive: true });
    const refused = await box.lam(["cache", "prune"], second);
    expect(refused).toMatchObject({ code: 2 });
    expect(refused.stderr).toContain("example/api:1");
    expect(refused.stderr).not.toContain("example/store:1");
    expect((await box.lam(["cache", "prune", "--yes"], second)).code).toBe(0);
    const left = await box.lam(["cache", "ls"], second);
    expect(left.stdout.match(/^\S+:\S+/gm)).toEqual(
      expect.arrayContaining(["busybox:1.37", "example/own:1", "example/store:1"]),
    );
    expect(left.stdout).not.toMatch(/api|bus:/);
  });

  it("deletes nothing while it cannot tell what a project needs", async () => {
    const { box, second } = await twoProjects();
    await box.ok("cache", "save");
    await box.write("lam.lock", "assets: [");
    const { code, stderr } = await box.lam(["cache", "prune", "--yes"], second);
    expect(code).toBe(3);
    expect(stderr).toContain("lam.lock");
    expect(await readdir(join(box.root, "home", "cache", "images"))).toHaveLength(8);
  });

  it("AC-09.13: rejects damaged archives and descriptions before importing anything", async () => {
    const box = await project();
    await box.ok("cache", "save");
    box.runtime.localImages.clear();
    box.runtime.manifests.clear();
    const path = archiveOf(box, "example/api:1");
    const [archive, record] = await Promise.all([
      readFile(path),
      readFile(path.replace(/tar$/, "json"), "utf8"),
    ]);
    const attempt = async (expected: string) => {
      clear(box);
      const { code, stderr } = await box.lam(["cache", "load"]);
      expect(stderr).toContain(expected);
      expect(code).toBe(3);
      expect(box.runtime.calls).toEqual([]);
      expect(box.runtime.manifests.size).toBe(0);
    };
    const flipped = Buffer.from(archive);
    flipped[flipped.indexOf("files of")]! ^= 1;
    await writeFile(path, flipped);
    await attempt("LAM_E_DIGEST_MISMATCH");
    await writeFile(path, archive);
    await writeFile(path.replace(/tar$/, "json"), record.replace("schemaVersion", "schemaversion"));
    await attempt("LAM_E_DIGEST_MISMATCH");
    await writeFile(path.replace(/tar$/, "json"), "{");
    await attempt("LAM_E_ARCHIVE_INVALID");
    await rm(path.replace(/tar$/, "json"));
    await attempt("LAM_E_ARCHIVE_INVALID");
    await writeFile(path.replace(/tar$/, "json"), record);
    await box.ok("cache", "load");
  });

  it("loads a single archive from elsewhere when the project uses its image", async () => {
    const { box, second } = await twoProjects();
    await box.ok("cache", "save");
    const other = await otherComputer(box);
    for (const type of ["tar", "json"]) {
      const from = archiveOf(box, "example/api:1").replace(/tar$/, type);
      await copyFile(from, join(other.root, `api.${type}`));
    }
    await other.write("../catalog/store/asset.lam.yaml", asset("store"));
    await other.ok("cache", "load", "../api.tar");
    expect(other.runtime.calls).toEqual(["load lam.local/example/api-1"]);
    await box.lam(["install"], second);
    const foreign = await box.lam(["cache", "load", archiveOf(box, "example/api:1")], second);
    expect(foreign.stderr).toContain("LAM_E_LOCK_MISMATCH");
  });
});

describe("lamctl bundle", () => {
  let box: Sandbox;
  let file: string;
  beforeEach(async () => {
    box = await project();
    await box.ok("bundle", "-o", "../made/bundle.tar");
    file = join(box.root, "made", "bundle.tar");
  });

  it("AC-09.8: starts a project on a computer that has nothing", async () => {
    const other = await otherComputer(box);
    const lock = await readLockText(other);
    expect(await other.lam(["up", "--offline"])).toMatchObject({ code: 6 });
    clear(other);
    await other.ok("bundle", "load", file, "--offline");
    // From the cache, not from an installed catalog that happens to have the same version.
    await other.ok("up", "--offline");
    expect(pulls(other)).toEqual([]);
    expect(other.runtime.calls.filter((call) => call.startsWith("load"))).toHaveLength(4);
    expect(await readLockText(other)).toBe(lock);
    const names = Object.keys(await other.snapshot());
    expect(names.filter((name) => /\.tmp|bundle\./.test(name))).toEqual([]);
  });

  it("AC-09.7: refuses a bundle with a single changed byte", async () => {
    const other = await otherComputer(box);
    const bytes = await readFile(file);
    bytes[bytes.indexOf("files of example/bus:1")]! ^= 1;
    await writeFile(file, bytes);
    const before = await other.snapshot();
    const { code, stderr } = await other.lam(["bundle", "load", file]);
    expect(stderr).toContain("LAM_E_DIGEST_MISMATCH");
    expect(code).toBe(3);
    expect(await other.snapshot()).toEqual(before);
    expect(other.runtime.calls).toEqual([]);
  });

  /** Forge the bundle, load it on another computer and return the error. Nothing may change. */
  async function rejection(change: Parameters<typeof forge>[2]): Promise<string> {
    const other = await otherComputer(box);
    const forged = join(box.root, "made", "forged.tar");
    await forge(file, forged, change);
    const before = await other.snapshot();
    const { code, stderr } = await other.lam(["bundle", "load", forged]);
    expect(code, stderr).toBe(3);
    expect(await other.snapshot()).toEqual(before);
    expect([...other.runtime.calls, ...other.runtime.manifests]).toEqual([]);
    return stderr;
  }
  const imageOf = ({ images }: Inventory, ref: string) =>
    images.find((image) => image.ref === ref)!;
  const fileOf = ({ digest }: { digest: string }) => `images/${hex(digest)}.tar`;

  /** Replace the archive of an image by one that is changed inside. */
  const replacing =
    (ref: string, edit: (files: Map<string, string>) => void, name?: string) =>
    async (inventory: Inventory, files: Map<string, Buffer>) => {
      const path = join(box.root, "made", "image.tar");
      await rm(path, { force: true });
      const image = fakeImage(ref, "linux/amd64");
      await saveFakeImage(
        path,
        image,
        name ?? box.runtime.images.archiveName(ref, image.digest),
        edit,
      );
      files.set(fileOf(imageOf(inventory, ref)), await readFile(path));
    };

  it("AC-09.13: rejects images that are not the locked ones", async () => {
    const other = fakeImage("example/evil:1", "linux/amd64");
    const cases: [string, Parameters<typeof forge>[2], string][] = [
      [
        "another manifest",
        (inventory) => void (imageOf(inventory, "example/api:1").manifest = other.manifest),
        "LAM_E_DIGEST_MISMATCH",
      ],
      [
        "another configuration",
        replacing("example/api:1", (files) => {
          for (const [name, text] of files)
            if (text.includes('"rootfs"')) files.set(name, other.config);
        }),
        "LAM_E_DIGEST_MISMATCH",
      ],
      [
        "another layer",
        replacing("example/api:1", (files) => {
          for (const [name, text] of files)
            if (text.startsWith("files of")) files.set(name, other.layer);
        }),
        "LAM_E_DIGEST_MISMATCH",
      ],
      [
        "a missing layer",
        replacing("example/api:1", (files) => {
          for (const [name, text] of files) if (text.startsWith("files of")) files.delete(name);
        }),
        "LAM_E_DIGEST_MISMATCH",
      ],
      [
        "the name of another image",
        replacing("example/api:1", () => undefined, "postgres:16"),
        "other image names: postgres:16",
      ],
      [
        "a second name",
        replacing("example/api:1", (files) => {
          files.set("repositories", JSON.stringify({ postgres: { "16": "x" } }));
        }),
        "other image names",
      ],
      [
        "a second image",
        replacing("example/api:1", (files) => {
          const [first] = JSON.parse(files.get("manifest.json")!) as unknown[];
          files.set("manifest.json", JSON.stringify([first, first]));
        }),
        "LAM_E_DIGEST_MISMATCH",
      ],
      [
        "a path out of the archive",
        replacing("example/api:1", (files) => files.set("../../evil", "x")),
        "LAM_E_PATH_ESCAPE",
      ],
      [
        "an image the lock does not have",
        (inventory) => void (imageOf(inventory, "example/api:1").ref = "example/evil:1"),
        "LAM_E_LOCK_MISMATCH",
      ],
    ];
    for (const [title, change, expected] of cases) {
      expect(await rejection(change), title).toContain(expected);
    }
  });

  it("AC-09.13: rejects bad inventories, missing files and other locks", async () => {
    const cases: [string, Parameters<typeof forge>[2], string][] = [
      [
        "an asset file that is changed",
        (inventory, files) => {
          for (const [name, content] of files) {
            if (content.includes("export default"))
              files.set(name, Buffer.from("export default 1;"));
          }
        },
        "LAM_E_ARCHIVE_INVALID",
      ],
      [
        "a missing file",
        (inventory, files) => void files.delete(fileOf(inventory.images[0]!)),
        "is missing",
      ],
      ["an extra file", (_inventory, files) => void files.set("extra", Buffer.from("x")), "extra"],
      [
        "a path as a name",
        (inventory, files) => {
          files.set("../../evil", Buffer.from("x"));
          inventory.files.push({ name: "../../evil", digest: digestOf("x"), size: 1 });
        },
        "../../evil, which nothing uses",
      ],
      [
        "an image left out",
        (inventory, files) => {
          const image = imageOf(inventory, "example/bus:1");
          files.delete(fileOf(image));
          inventory.images = inventory.images.filter((item) => item !== image);
          inventory.files = inventory.files.filter(({ name }) => name !== fileOf(image));
        },
        "the image example/bus:1 for bus is missing",
      ],
      ["an unknown field", (inventory) => void (inventory.trusted = true), "LAM_E_ARCHIVE_INVALID"],
      [
        "a newer format",
        (inventory) => void (inventory.bundleVersion = 2),
        "LAM_E_VERSION_UNSUPPORTED",
      ],
      [
        "another lock",
        (_inventory, files) => {
          const lock = files.get("lam.lock")!.toString();
          files.set("lam.lock", Buffer.from(lock.replaceAll("example/api:1", "example/api:2")));
        },
        "LAM_E_LOCK_MISMATCH",
      ],
    ];
    for (const [title, change, expected] of cases) {
      expect(await rejection(change), title).toContain(expected);
    }
    const other = await otherComputer(box);
    await other.write("no-bundle.tar", "something else");
    expect((await other.lam(["bundle", "load", "no-bundle.tar"])).stderr).toContain(
      "LAM_E_ARCHIVE_INVALID",
    );
    const reordered = join(box.root, "made", "reordered.tar");
    await pack(reordered, new Map([...(await unpack(file))].reverse()));
    expect((await other.lam(["bundle", "load", reordered])).stderr).toContain(
      "bundle.json is missing",
    );
    expect((await other.lam(["bundle", "load", "nothing.tar"])).stderr).toContain(
      "there is no file",
    );
  });

  it("AC-09.9: carries both processors, API descriptions and what they refer to", async () => {
    const documents: Record<string, string> = {
      "/api.json": JSON.stringify({
        openapi: "3.0.0",
        paths: { "/a": { get: { responses: { 200: { $ref: "./parts/answer.json" } } } } },
      }),
      "/parts/answer.json": JSON.stringify({ description: "an answer" }),
    };
    const server = createServer(({ url }, response) => response.end(documents[url!]));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    onTestFinished(() => void server.close());
    const { port } = server.address() as { port: number };
    const shop = await project(
      `, rates: { use: ./rates.lam.yaml, with: { spec: "http://127.0.0.1:${port}/api.json" } }`,
    );
    await shop.write(
      "rates.lam.yaml",
      `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: rates, version: 1.0.0 }
spec:
  platforms: [linux/amd64]
  parameters: { spec: { type: string, required: true } }
  services:
    main:
      image: example/rates:1
      files: [{ target: /api, openapi: { document: spec } }]
      readiness: { exec: ["true"], interval: 10ms }
`,
    );
    const made = await shop.ok("bundle", "--all-platforms", "-o", "../all.tar", "--json");
    expect(JSON.parse(made.stdout)).toMatchObject({
      platforms: ["linux/amd64", "linux/arm64"],
      unsupported: [{ instance: "rates", image: "example/rates:1", platform: "linux/arm64" }],
    });
    server.close();
    const { images, specs, assets } = JSON.parse(
      (await unpack(join(shop.root, "all.tar"))).get("bundle.json")!.toString(),
    ) as Inventory;
    expect(images.map(({ ref, platform }) => `${ref} ${platform}`).sort()).toEqual([
      "busybox:1.37 linux/amd64",
      "busybox:1.37 linux/arm64",
      ...["api", "bus"].flatMap((name) =>
        ["amd64", "arm64"].map((arch) => `example/${name}:1 linux/${arch}`),
      ),
      "example/rates:1 linux/amd64",
      "example/store:1 linux/amd64",
      "example/store:1 linux/arm64",
    ]);
    expect(specs).toHaveLength(2);
    expect(assets.map(({ manifest, files }) => [manifest.name, files.length])).toEqual(
      expect.arrayContaining([
        ["bus", 2],
        ["store", 1],
      ]),
    );

    const pc = await otherComputer(shop);
    await pc.ok("bundle", "load", join(shop.root, "all.tar"));
    await pc.ok("up", "--offline");
    expect([...pc.runtime.usedImages.values()].sort()).toEqual(
      ["api", "bus", "rates", "store"].map(
        (name) => `example/${name}:1@${digestOf(`example/${name}:1`)}`,
      ),
    );

    // On a Mac, the image that only exists for Intel is emulated.
    const arm = await otherComputer(shop);
    arm.runtime.platform = "linux/arm64";
    await arm.ok("bundle", "load", join(shop.root, "all.tar"));
    await arm.ok("up", "--offline");
    expect([...arm.runtime.usedImages.values()].sort()).toEqual([
      ...["api", "bus"].map(
        (name) => `example/${name}:1@${digestOf(`example/${name}:1`, "linux/arm64")}`,
      ),
      `example/rates:1@${digestOf("example/rates:1")}`,
      `example/store:1@${digestOf("example/store:1", "linux/arm64")}`,
    ]);

    // The same file on a Mac, for a project that supports it.
    await box.ok("bundle", "--all-platforms", "-o", "../made/all.tar");
    const mac = await otherComputer(box);
    mac.runtime.platform = "linux/arm64";
    const wrong = await mac.lam(["bundle", "load", file]);
    expect(wrong.stderr).toContain(
      "the bundle is for linux/amd64, but Docker runs linux/arm64 here",
    );
    expect(wrong.code).toBe(3);
    await mac.ok("bundle", "load", join(box.root, "made", "all.tar"));
    await mac.ok("up", "--offline");
    expect([...mac.runtime.usedImages.values()]).toContain(
      `example/bus:1@${digestOf("example/bus:1", "linux/arm64")}`,
    );
  });

  it("AC-09.14: a newer lamctl accepts what its release index knows, and nothing else", async () => {
    const lock = await readLockText(box);
    const entry = (name: string) => JSON.parse(released.get(name)!) as Record<string, unknown>;
    const { assets } = JSON.parse((await unpack(file)).get("bundle.json")!.toString()) as {
      assets: {
        manifest: { name: string; digest: string };
        files: { path: string; digest: string }[];
      }[];
    };
    const released = new Map(
      assets.map(({ manifest, files }) => [
        manifest.name,
        JSON.stringify({
          cliVersion: "1.0.0",
          manifest: manifest.digest,
          files,
          ...(manifest.name === "bus"
            ? { generator: files.find(({ path }) => path === "generate.mjs")!.digest }
            : {}),
        }),
      ]),
    );
    const newer = async (known: readonly string[]): Promise<Sandbox> => {
      const other = await otherComputer(box);
      const catalog = join(other.root, "catalog");
      for (const name of ["store", "bus"]) {
        const extra = name === "bus" ? GENERATOR + REQUIRES : "";
        const text = asset(name, extra, `example/${name}:2`).replace("1.0.0", "2.0.0");
        await other.write(`../catalog/${name}/asset.lam.yaml`, text);
      }
      await other.write("../catalog/bus/generate.mjs", "throw new Error('the wrong version');\n");
      const index = Object.fromEntries(known.map((name) => [name, { "1.0.0": entry(name) }]));
      other.services = {
        catalogDir: catalog,
        releaseIndex: { indexVersion: 1, assets: index } as never,
      };
      return other;
    };
    const stranger = await newer(["store"]);
    const refused = await stranger.lam(["bundle", "load", file]);
    expect(refused.stderr).toContain("built-in asset bus 1.0.0 was never released");
    expect(refused.code).toBe(3);
    expect(stranger.runtime.calls).toEqual([]);

    const other = await newer(["store", "bus"]);
    await other.ok("bundle", "load", file, "--offline");
    await other.ok("up", "--offline");
    expect(pulls(other)).toEqual([]);
    expect(await readLockText(other)).toBe(lock);
    expect(other.runtime.usedImages.get("bus/main")).toContain("example/bus:1@");
  });

  it("asks for licenses on the receiving computer and brings no approvals along", async () => {
    const terms = '  eula: { id: api-terms, url: "https://example.com/t", text: For tests only }\n';
    await box.write("api.lam.yaml", asset("api", terms));
    box.env.LAM_ACCEPT_EULA = "api-terms";
    await box.ok("bundle", "-o", file);
    const other = await otherComputer(box);
    const { code, stderr } = await other.lam(["bundle", "load", file]);
    expect(stderr).toContain("LAM_E_EULA_REQUIRED");
    expect(code).toBe(3);
    expect(other.runtime.calls).toEqual([]);
    expect(Object.keys(await other.snapshot()).filter((name) => name.includes("config"))).toEqual(
      [],
    );
  });

  it("does not replace a folder and needs a checkout with a lock", async () => {
    expect((await box.lam(["bundle", "-o", "."])).code).toBe(2);
    const other = await otherComputer(box);
    await rm(join(other.dir, "lam.lock"));
    expect((await other.lam(["bundle", "load", file])).stderr).toContain("LAM_E_LOCK_MISMATCH");
  });
});

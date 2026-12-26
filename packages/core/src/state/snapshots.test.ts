import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import type { SnapshotIndex } from "../schema/machine-files.js";
import { SnapshotStore } from "./snapshots.js";

const FACTS = {
  strategy: "volume",
  asset: "db",
  manifestVersion: "1.0.0",
  lamVersion: "1.0.0",
  compatibility: { data: "db-1" },
  seed: null,
} as unknown as Parameters<SnapshotStore["publish"]>[1];

async function saved() {
  const root = await mkdtemp(join(tmpdir(), "lam-snapshots-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const store = new SnapshotStore(root);
  await store.publish("db", { ...FACTS, name: "x" }, async (dir) => {
    await writeFile(join(dir, "data.tar"), "the data");
    await writeFile(join(dir, "logs.tar"), Buffer.alloc(3_000_000, 7));
  });
  const folder = join(root, ".lam", "snapshots", "db");
  const archive = join(folder, "x.tar.gz");
  const index = join(folder, "index.json");
  /** Change the unpacked archive, and make the index agree with the result. */
  const forge = async (
    change: (tar: Buffer) => Buffer,
    edit: (entry: SnapshotIndex["snapshots"][number]) => void = () => undefined,
  ) => {
    const bytes = gzipSync(change(gunzipSync(await readFile(archive))));
    await writeFile(archive, bytes);
    const parsed = JSON.parse(await readFile(index, "utf8")) as SnapshotIndex;
    const [entry] = parsed.snapshots;
    entry!.size = bytes.length;
    entry!.digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    edit(entry!);
    await writeFile(index, JSON.stringify(parsed));
  };
  return { root, store, folder, forge };
}

/** Change a header and correct its checksum. */
function header(tar: Buffer, change: (block: Buffer) => void): Buffer {
  const copy = Buffer.from(tar);
  const block = copy.subarray(0, 512);
  change(block);
  block.fill(32, 148, 156);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return copy;
}
const rename = (name: string) => (tar: Buffer) =>
  header(tar, (block) => {
    block.fill(0, 0, 100);
    block.write(name, 0);
  });

it("gives back what was stored", async () => {
  const { store, folder } = await saved();
  const { dir, dispose } = await store.open("db", "x");
  expect(await readFile(join(dir, "data.tar"), "utf8")).toBe("the data");
  expect((await readFile(join(dir, "logs.tar"))).equals(Buffer.alloc(3_000_000, 7))).toBe(true);
  await dispose();
  expect((await readdir(folder)).sort()).toEqual(["index.json", "x.tar.gz"]);
});

it.each<[string, (tar: Buffer) => Buffer]>([
  ["a file outside the folder", rename("../../../escaped")],
  ["an absolute path", rename("/tmp/escaped")],
  ["a path of Windows", rename("C:\\escaped")],
  ["a file nobody knows", rename("other.tar")],
  ["a link", (tar) => header(tar, (block) => block.write("2", 156))],
  ["a hard link", (tar) => header(tar, (block) => block.write("1", 156))],
  ["a device", (tar) => header(tar, (block) => block.write("3", 156))],
  ["the same file twice", (tar) => Buffer.concat([tar.subarray(0, 1024), tar])],
  ["more data than announced", (tar) => header(tar, (block) => block.write("00000000777\0", 124))],
  [
    "another content",
    (tar) => Buffer.concat([tar.subarray(0, 512), Buffer.from("THE"), tar.subarray(515)]),
  ],
  ["half an archive", (tar) => tar.subarray(0, 2_000)],
])("AC-12.11: an archive with %s is refused, even when the index agrees", async (_, change) => {
  const { root, store, folder, forge } = await saved();
  await forge(change);
  await expect(store.open("db", "x")).rejects.toMatchObject({
    code: "LAM_E_SNAPSHOT_CORRUPT",
    message: expect.stringContaining("the snapshot x of db") as string,
  });
  expect((await readdir(folder)).sort()).toEqual(["index.json", "x.tar.gz"]);
  expect(await readdir(root)).toEqual([".lam"]);
});

it("AC-12.11: the index cannot name a file outside the folder either", async () => {
  const { root, store, forge } = await saved();
  await mkdir(join(root, "outside"));
  await forge(rename("../../../../outside/x"), ({ files }) => {
    files[0]!.path = "../../../../outside/x";
  });
  await expect(store.open("db", "x")).rejects.toMatchObject({ code: "LAM_E_SNAPSHOT_CORRUPT" });
  expect(await readdir(join(root, "outside"))).toEqual([]);
});

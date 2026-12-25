import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it, onTestFinished } from "vitest";
import { type TarItem, type TarSource, readTar, writeTar } from "./tar.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lam-tar-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
});

async function contents(path: string): Promise<[TarItem, Buffer][]> {
  const found: [TarItem, Buffer][] = [];
  await readTar(path, (item) => {
    const chunks: Buffer[] = [];
    return {
      write: (chunk) => void chunks.push(Buffer.from(chunk)),
      end: () => void found.push([item, Buffer.concat(chunks)]),
    };
  });
  return found;
}

it("reads what it wrote, whatever the sizes are", async () => {
  // Around the size of a block, and of the pieces files are read in.
  const sizes = [0, 1, 511, 512, 513, (1 << 20) - 512, (1 << 20) + 1, 3_000_000];
  const files = sizes.map((size, index) => ({
    name: `files/${index}`,
    content: randomBytes(size),
  }));
  const big = join(dir, "big");
  await writeFile(big, files.at(-1)!.content);
  const sources: TarSource[] = [...files, { name: "from-disk", file: big, size: 3_000_000 }];
  await writeTar(join(dir, "a.tar"), sources);
  await writeTar(join(dir, "b.tar"), sources);
  const found = await contents(join(dir, "a.tar"));
  expect(found.map(([{ name }]) => name)).toEqual(sources.map(({ name }) => name));
  for (const [index, { content }] of files.entries()) {
    expect(found[index]![1].equals(content), files[index]!.name).toBe(true);
  }
  expect(found.at(-1)![1].equals(files.at(-1)!.content)).toBe(true);
  const [a, b] = await Promise.all(["a.tar", "b.tar"].map((name) => readFile(join(dir, name))));
  expect(a!.equals(b!)).toBe(true);
});

it("understands long names of other programs, links and folders", async () => {
  const path = join(dir, "a.tar");
  const long = `${"folder/".repeat(20)}file`;
  const record = (text: string): string => {
    let length = text.length + 3;
    while (`${length} ${text}\n`.length !== length) length++;
    return `${length} ${text}\n`;
  };
  await writeTar(path, [
    { name: "pax", content: Buffer.from(record(`path=${long}`)) },
    { name: "short", content: Buffer.from("one") },
    { name: "gnu", content: Buffer.from(`${long}\0`) },
    { name: "short", content: Buffer.from("two") },
  ]);
  const bytes = await readFile(path);
  /** Change the type of the entry with this name, and repair the checksum. */
  const retype = (name: string, flag: string): void => {
    const start = bytes.indexOf(`${name}\0`);
    bytes.write(flag, start + 156);
    bytes.fill(" ", start + 148, start + 156);
    const sum = bytes.subarray(start, start + 512).reduce((all, byte) => all + byte, 0);
    bytes.write(`${sum.toString(8).padStart(6, "0")}\0 `, start + 148);
  };
  retype("pax", "x");
  retype("gnu", "L");
  await writeFile(path, bytes);
  const found = await contents(path);
  expect(found.map(([{ name }, content]) => [name, String(content)])).toEqual([
    [long, "one"],
    [long, "two"],
  ]);
});

it("refuses damaged and incomplete archives", async () => {
  const path = join(dir, "a.tar");
  await writeTar(path, [{ name: "file", content: randomBytes(2000) }]);
  const bytes = await readFile(path);
  const broken = Buffer.from(bytes);
  broken[3]! ^= 1;
  for (const content of [
    broken,
    bytes.subarray(0, 1500),
    Buffer.from("no archive"),
    Buffer.alloc(0),
  ]) {
    await writeFile(path, content);
    await expect(contents(path)).rejects.toMatchObject({ code: "LAM_E_ARCHIVE_INVALID" });
  }
});

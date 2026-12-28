import { readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { errorCode, writeFileAtomic } from "../util/atomic.js";
import type { Fixture } from "./recording.js";

const FOLDERS = ["mappings", "__files"] as const;
const LEFTOVER = /\.\d+-[0-9a-f]{8}\.tmp$/;

async function namesIn(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
}

/** Delete what an interrupted write left in the folders of a mock. */
export async function removeLeftovers(dir: string): Promise<void> {
  for (const folder of FOLDERS) {
    for (const name of await namesIn(join(dir, folder))) {
      if (LEFTOVER.test(name)) await rm(join(dir, folder, name), { force: true });
    }
  }
}

/**
 * Write recorded fixtures into the folder of a mock. Either all of them are written, or the folder
 * stays as it was. Returns the paths of the files that changed, relative to the folder.
 */
export async function publishFixtures(
  dir: string,
  fixtures: readonly Fixture[],
): Promise<string[]> {
  await removeLeftovers(dir);
  // Bodies come first, so that no mapping ever refers to a missing file.
  const files = new Map<string, Buffer>([
    ...fixtures.flatMap(({ body }): [string, Buffer][] =>
      body ? [[`__files/${body.file}`, body.content]] : [],
    ),
    ...fixtures.map(({ name, mapping }): [string, Buffer] => [
      `mappings/${name}.json`,
      Buffer.from(mapping),
    ]),
  ]);
  const before = new Map<string, Buffer | undefined>();
  try {
    for (const [path, content] of files) {
      const old = await readFile(join(dir, path)).catch(() => undefined);
      if (old?.equals(content)) continue;
      before.set(path, old);
      await writeFileAtomic(join(dir, path), content);
    }
  } catch (error) {
    for (const [path, old] of before) {
      if (old) await writeFileAtomic(join(dir, path), old);
      else await rm(join(dir, path), { force: true });
    }
    throw error;
  }
  // An earlier recording of the same request may have had a body of another kind.
  const names = new Set(fixtures.map(({ name }) => name));
  for (const file of await namesIn(join(dir, "__files"))) {
    const isObsolete = names.has(file.replace(/\.[^.]*$/, "")) && !files.has(`__files/${file}`);
    if (!isObsolete) continue;
    await rm(join(dir, "__files", file));
    before.set(`__files/${file}`, undefined);
  }
  return [...before.keys()].sort();
}

import { copyFile, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { HELPER_IMAGE, type TarSource, digestBytes, readTar, writeTar } from "@lam/core";
import { fixtureDigests } from "@lam/testkit";
import { afterAll, beforeAll } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

/** The fake runtime can only make images up, not the real helper image with its fixed digest. */
export function useFakeHelper(): void {
  const original = { ...HELPER_IMAGE.digests };
  beforeAll(() => {
    Object.assign(HELPER_IMAGE.digests, fixtureDigests([HELPER_IMAGE.ref])[HELPER_IMAGE.ref]);
  });
  afterAll(() => {
    Object.assign(HELPER_IMAGE.digests, original);
  });
}

/** The same checkout on another computer: other LAM_HOME, other Docker, no generated files. */
export async function otherComputer(box: Sandbox): Promise<Sandbox> {
  const other = await Sandbox.create();
  for (const entry of await readdir(box.dir, { recursive: true, withFileTypes: true })) {
    const source = join(entry.parentPath, entry.name);
    const path = relative(box.dir, source);
    if (!entry.isFile() || /^\.lam[\\/]/.test(path)) continue;
    await mkdir(dirname(join(other.dir, path)), { recursive: true });
    await copyFile(source, join(other.dir, path));
  }
  other.services = { ...box.services };
  return other;
}

export async function unpack(path: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  await readTar(path, ({ name }) => {
    const chunks: Buffer[] = [];
    return {
      write: (chunk) => void chunks.push(Buffer.from(chunk)),
      end: () => void files.set(name, Buffer.concat(chunks)),
    };
  });
  return files;
}

export async function pack(path: string, files: ReadonlyMap<string, Uint8Array>): Promise<void> {
  await rm(path, { force: true });
  await writeTar(
    path,
    [...files].map(([name, content]): TarSource => ({ name, content })),
  );
}

export interface Inventory {
  files: { name: string; digest: string; size: number }[];
  images: {
    ref: string;
    digest: string;
    platform: string;
    manifest: string;
    archive: { digest: string; size: number };
  }[];
  assets: { source: string; manifest: { name: string; version: string }; files: unknown[] }[];
  specs: string[];
  [field: string]: unknown;
}

/**
 * Change a bundle the way someone would who knows its format: the inventory lists the changed
 * content, so only comparing it with the lock can reveal the change.
 */
export async function forge(
  from: string,
  to: string,
  change: (inventory: Inventory, files: Map<string, Buffer>) => void | Promise<void>,
): Promise<void> {
  const files = await unpack(from);
  const inventory = JSON.parse(files.get("bundle.json")!.toString()) as Inventory;
  await change(inventory, files);
  for (const image of inventory.images) {
    const content = files.get(`images/${image.digest.slice("sha256:".length)}.tar`);
    if (content) image.archive = { digest: digestBytes(content), size: content.length };
  }
  for (const file of inventory.files) {
    const content = files.get(file.name);
    if (content) Object.assign(file, { digest: digestBytes(content), size: content.length });
  }
  files.set("bundle.json", Buffer.from(JSON.stringify(inventory)));
  await pack(to, files);
}

export const readLockText = (box: Sandbox): Promise<string> =>
  readFile(`${box.dir}/lam.lock`, "utf8");

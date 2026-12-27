import type * as Fs from "node:fs/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadProjectFile } from "../load.js";
import { DiskTree } from "../resolve/file-tree.js";
import { canonicalPath, pathKind, readTextIfExists } from "./files.js";

const blocked = vi.hoisted(() => ({ times: 0 }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof Fs>();
  /** Fails like Windows does while an antivirus looks at the file. */
  const wrap =
    <Args extends unknown[], Result>(operation: (...args: Args) => Promise<Result>) =>
    (...args: Args): Promise<Result> =>
      blocked.times-- > 0
        ? Promise.reject(Object.assign(new Error("busy"), { code: "EBUSY" }))
        : operation(...args);
  return {
    ...real,
    readFile: wrap(real.readFile as (path: string) => Promise<unknown>),
    readdir: wrap(real.readdir as (path: string) => Promise<unknown>),
    realpath: wrap(real.realpath as (path: string) => Promise<unknown>),
    stat: wrap(real.stat as (path: string) => Promise<unknown>),
  };
});

it("files that are blocked for a moment are read again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lam-files-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "lam.yaml");
  await writeFile(path, "lamVersion: 1\nname: shop\n");
  const tree = new DiskTree(dir);
  const real = await canonicalPath(path);
  const during = <Result>(operation: () => Promise<Result>): Promise<Result> => {
    blocked.times = 2;
    return operation();
  };
  expect(await during(() => readTextIfExists(path))).toContain("shop");
  expect(await during(() => pathKind(path))).toBe("file");
  expect(await during(() => canonicalPath(path))).toBe(real);
  expect((await during(() => loadProjectFile(path))).model?.name).toBe("shop");
  expect(Buffer.from(await during(() => tree.read("lam.yaml"))).toString()).toContain("shop");
  expect(await during(() => tree.list("."))).toEqual(["lam.yaml"]);
});

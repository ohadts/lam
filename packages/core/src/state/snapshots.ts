import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { type FileHandle, mkdir, open, readdir, rename, rm, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { LamError } from "../errors/lam-error.js";
import {
  type SnapshotEntry,
  type SnapshotIndex,
  SnapshotIndexSchema,
} from "../schema/machine-files.js";
import {
  errorCode,
  finishTemporary,
  retryTransient,
  temporaryPath,
  writeFileAtomic,
} from "../util/atomic.js";
import { readTextIfExists } from "../util/files.js";
import { readTar, writeTarGz } from "../util/tar.js";
import { STATE_DIR, ensureStateDir } from "./state-store.js";

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
/** Windows reserves these, also with an extension. */
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

export function checkSnapshotName(name: string): void {
  if (NAME.test(name) && !DEVICE.test(name)) return;
  throw new LamError("LAM_E_USAGE", `"${name}" cannot be the name of a snapshot`, {
    hint: "use up to 64 letters, digits, dots, dashes and underscores",
  });
}

/** What `publish` cannot find out by itself. */
export type SnapshotFacts = Pick<
  SnapshotEntry,
  "strategy" | "asset" | "manifestVersion" | "compatibility" | "lamVersion" | "seed"
> & { name: string };

export interface OpenedSnapshot {
  entry: SnapshotEntry;
  /** Folder with the verified files of the snapshot. */
  dir: string;
  dispose: () => Promise<void>;
}

/**
 * Snapshots of one project: `.lam/snapshots/<instance>/<name>.tar.gz` with an `index.json`. An
 * archive only counts once the index lists it.
 */
export class SnapshotStore {
  readonly #stateDir: string;

  constructor(projectDir: string) {
    this.#stateDir = join(projectDir, STATE_DIR);
  }

  #dir(instance: string): string {
    return join(this.#stateDir, "snapshots", instance);
  }

  async list(instance: string): Promise<SnapshotEntry[]> {
    const path = join(this.#dir(instance), "index.json");
    const text = await readTextIfExists(path);
    if (text === undefined) return [];
    try {
      return SnapshotIndexSchema.parse(JSON.parse(text)).snapshots;
    } catch (error) {
      throw new LamError("LAM_E_SNAPSHOT_CORRUPT", `${path} is damaged`, {
        cause: error,
        hint: "restore the file from a backup; the archives next to it are untouched",
      });
    }
  }

  /** Instances with a folder for snapshots, sorted. */
  async instances(): Promise<string[]> {
    try {
      const entries = await readdir(join(this.#stateDir, "snapshots"), { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory())
        .map(({ name }) => name)
        .sort();
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    }
  }

  async find(instance: string, name: string): Promise<SnapshotEntry | undefined> {
    return (await this.list(instance)).find((entry) => entry.name === name);
  }

  /** Refuse a name that is taken. File systems may not distinguish upper and lower case. */
  async assertFree(instance: string, name: string): Promise<void> {
    const taken = (await this.list(instance)).find(
      (entry) => entry.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) {
      throw new LamError(
        "LAM_E_SNAPSHOT_EXISTS",
        `${instance} already has a snapshot named ${taken.name}`,
      );
    }
  }

  /**
   * Store what `capture` writes into the folder it is given. Nothing is visible before all of it
   * is complete.
   */
  async publish(
    instance: string,
    facts: SnapshotFacts,
    capture: (dir: string) => Promise<void>,
  ): Promise<SnapshotEntry> {
    const { name } = facts;
    checkSnapshotName(name);
    await this.assertFree(instance, name);
    const dir = this.#dir(instance);
    await ensureStateDir(this.#stateDir);
    await mkdir(dir, { recursive: true });
    const createdAt = new Date().toISOString();
    const work = temporaryPath(join(dir, `${name}.content`));
    const archive = temporaryPath(join(dir, `${name}.archive`));
    try {
      await mkdir(work);
      await capture(work);
      const paths = (await readdir(work)).sort();
      const files = [];
      for (const path of paths) files.push({ path, ...(await measure(join(work, path))) });
      const sources = files.map(({ path, size }) => ({ name: path, file: join(work, path), size }));
      await writeTarGz(archive, sources);
      const entry: SnapshotEntry = { ...facts, createdAt, files, ...(await measure(archive)) };
      await retryTransient(() => rename(archive, this.#archive(instance, name)));
      await this.#write(instance, [...(await this.list(instance)), entry]);
      return entry;
    } finally {
      await discard(work);
      await discard(archive);
    }
  }

  #archive(instance: string, name: string): string {
    return join(this.#dir(instance), `${name}.tar.gz`);
  }

  #write(instance: string, snapshots: SnapshotEntry[]): Promise<void> {
    const index: SnapshotIndex = { snapshotsVersion: 1, snapshots };
    return writeFileAtomic(
      join(this.#dir(instance), "index.json"),
      `${JSON.stringify(index, null, 2)}\n`,
    );
  }

  /** Unpack a snapshot after checking every byte of it. Changes nothing but temporary files. */
  async open(instance: string, name: string): Promise<OpenedSnapshot> {
    const entry = await this.find(instance, name);
    if (!entry) {
      throw new LamError("LAM_E_SNAPSHOT_NOT_FOUND", `${instance} has no snapshot named ${name}`);
    }
    const corrupt = (what: string, cause?: unknown): LamError =>
      new LamError("LAM_E_SNAPSHOT_CORRUPT", `the snapshot ${name} of ${instance} ${what}`, {
        cause,
      });
    const archive = this.#archive(instance, name);
    const found = await measure(archive).catch((error: unknown) => {
      throw corrupt("cannot be read", error);
    });
    if (found.size !== entry.size || found.digest !== entry.digest) {
      throw corrupt("is damaged: its archive was changed or cut off");
    }
    const needed = entry.files.reduce((sum, { size }) => sum + size, 0);
    const { bavail, bsize } = await statfs(this.#dir(instance));
    if (bavail * bsize < needed) {
      const megabytes = Math.ceil(needed / 1024 ** 2);
      throw new LamError(
        "LAM_E_SNAPSHOT_FAILED",
        `unpacking the snapshot ${name} of ${instance} needs ${megabytes} MB of free disk space`,
        { hint: "free some disk space and try again; nothing was changed" },
      );
    }
    const dir = temporaryPath(join(this.#dir(instance), `${name}.content`));
    const dispose = (): Promise<void> => discard(dir);
    let output: FileHandle | undefined;
    try {
      await mkdir(dir);
      const expected = new Map(entry.files.map(({ path, size }) => [path, size]));
      await readTar({ name: archive, gzip: true }, async (item) => {
        const size = expected.get(item.name);
        // The index only allows relative paths, so nothing is written outside the folder.
        if (item.type !== "file" || size === undefined) {
          throw corrupt(`contains an unknown file: ${item.name}`);
        }
        expected.delete(item.name);
        if (item.size !== size) throw corrupt(`has a damaged ${item.name}`);
        const file = await open(join(dir, item.name), "wx", 0o600);
        output = file;
        return {
          write: async (chunk) => {
            for (let start = 0; start < chunk.length;) {
              start += (await file.write(chunk, start)).bytesWritten;
            }
          },
          end: () => file.close(),
        };
      });
      for (const { path, size, digest } of entry.files) {
        const actual = await measure(join(dir, path)).catch(() => undefined);
        if (!actual) throw corrupt(`is incomplete: ${path} is missing`);
        if (actual.size !== size || actual.digest !== digest)
          throw corrupt(`has a damaged ${path}`);
      }
    } catch (error) {
      // Windows does not delete a folder with an open file. Closing twice does no harm.
      await output?.close();
      await dispose();
      throw error instanceof LamError && error.code === "LAM_E_SNAPSHOT_CORRUPT"
        ? error
        : corrupt("cannot be unpacked", error);
    }
    return { entry, dir, dispose };
  }

  /** Delete every snapshot of an instance. */
  async removeAll(instance: string): Promise<void> {
    await rm(this.#dir(instance), { recursive: true, force: true, maxRetries: 5 });
  }
}

async function measure(path: string): Promise<{ size: number; digest: string }> {
  const { size } = await stat(path);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return { size, digest: `sha256:${hash.digest("hex")}` };
}

async function discard(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 5 });
  finishTemporary(path);
}

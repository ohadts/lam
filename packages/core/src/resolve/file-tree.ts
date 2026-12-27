import { readFile, readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { LamError } from "../errors/lam-error.js";
import { errorCode, retryTransient } from "../util/atomic.js";
import { pathKind } from "../util/files.js";

/** File contents by path, relative to the folder of the manifest, with forward slashes. */
export type AssetFiles = ReadonlyMap<string, Uint8Array>;

/** Read-only access to the folder an asset lives in. Paths use forward slashes. */
export interface FileTree {
  kind(path: string): Promise<"file" | "directory" | undefined>;
  read(path: string): Promise<Uint8Array>;
  /** Names in a folder, sorted. */
  list(path: string): Promise<string[]>;
}

/**
 * Give text files `\n` line endings, so that a checkout on Windows has the same digests as one on
 * Linux and scripts work inside containers. Binary files are left alone.
 */
export function normalizeLineEndings(content: Uint8Array): Uint8Array {
  if (!content.includes(13) || content.includes(0)) return content;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content);
    return Buffer.from(text.replaceAll("\r\n", "\n"), "utf8");
  } catch {
    return content;
  }
}

/** A folder on disk. Links that lead out of it are refused. */
export class DiskTree implements FileTree {
  readonly #root: string;
  readonly #normalize: boolean;

  constructor(root: string, { normalizeText = false } = {}) {
    this.#root = root;
    this.#normalize = normalizeText;
  }

  async #locate(path: string): Promise<string> {
    const target = join(this.#root, path);
    try {
      const [root, real] = await retryTransient(() =>
        Promise.all([realpath(this.#root), realpath(target)]),
      );
      const inside = relative(root, real);
      if (inside === ".." || inside.startsWith(`..${sep}`) || join(root, inside) !== real) {
        throw new LamError("LAM_E_PATH_ESCAPE", `${target} is a link that leaves ${this.#root}`);
      }
      return real;
    } catch (error) {
      if (error instanceof LamError) throw error;
      if (errorCode(error) === "ENOENT") return target;
      throw new LamError("LAM_E_FILE_UNREADABLE", `cannot read ${target}`, { cause: error });
    }
  }

  async kind(path: string): Promise<"file" | "directory" | undefined> {
    return pathKind(await this.#locate(path));
  }

  async read(path: string): Promise<Uint8Array> {
    const target = await this.#locate(path);
    try {
      const content = await retryTransient(() => readFile(target));
      return this.#normalize ? normalizeLineEndings(content) : content;
    } catch (error) {
      const missing = errorCode(error) === "ENOENT";
      const message = missing ? `${target} does not exist` : `cannot read ${target}`;
      throw new LamError("LAM_E_FILE_UNREADABLE", message, { cause: error });
    }
  }

  async list(path: string): Promise<string[]> {
    const target = await this.#locate(path);
    return (await retryTransient(() => readdir(target))).sort();
  }
}

/** Files held in memory, such as those of a downloaded asset. */
export class MemoryTree implements FileTree {
  readonly #files: AssetFiles;

  constructor(files: AssetFiles) {
    this.#files = files;
  }

  kind(path: string): Promise<"file" | "directory" | undefined> {
    if (this.#files.has(path)) return Promise.resolve("file");
    const inside = [...this.#files.keys()].some((file) => file.startsWith(`${path}/`));
    return Promise.resolve(inside ? "directory" : undefined);
  }

  read(path: string): Promise<Uint8Array> {
    const content = this.#files.get(path);
    if (content) return Promise.resolve(content);
    return Promise.reject(new LamError("LAM_E_FILE_UNREADABLE", `the asset has no file ${path}`));
  }

  list(path: string): Promise<string[]> {
    const names = [...this.#files.keys()]
      .filter((file) => file.startsWith(`${path}/`))
      .map((file) => file.slice(path.length + 1).split("/")[0]!);
    return Promise.resolve([...new Set(names)].sort());
  }
}

/** A folder of another tree. */
export class SubTree implements FileTree {
  readonly #tree: FileTree;
  readonly #folder: string;

  constructor(tree: FileTree, folder: string) {
    this.#tree = tree;
    this.#folder = folder;
  }

  #inside(path: string): string {
    return this.#folder === "" ? path : `${this.#folder}/${path}`;
  }

  kind(path: string): Promise<"file" | "directory" | undefined> {
    return this.#tree.kind(this.#inside(path));
  }

  read(path: string): Promise<Uint8Array> {
    return this.#tree.read(this.#inside(path));
  }

  list(path: string): Promise<string[]> {
    return this.#tree.list(this.#inside(path));
  }
}

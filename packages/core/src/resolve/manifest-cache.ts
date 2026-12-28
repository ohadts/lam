import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { finishTemporary, retryTransient, temporaryPath } from "../util/atomic.js";
import { digestBytes, digestData } from "../util/digest.js";
import { type LockEntry, type ResolvedAsset, sortedFiles } from "./asset.js";
import type { AssetFiles } from "./file-tree.js";

type Identity = Pick<LockEntry, "source" | "manifest" | "files">;

/**
 * Asset files under `~/.lam/cache/manifests`, by source and digest (specs/01 §6). Nothing in the
 * cache is trusted: files are compared with the digests of the lock every time they are read.
 */
export class ManifestCache {
  readonly #root: string;

  constructor(cacheDir: string) {
    this.#root = join(cacheDir, "manifests");
  }

  #folder({ source, manifest, files }: Identity): string {
    const digest = digestData(sortedFiles(files)).slice("sha256:".length, "sha256:".length + 16);
    return join(this.#root, source, manifest.name, `${manifest.version}-${digest}`);
  }

  /** The files of a locked asset, or undefined when they are missing, incomplete or changed. */
  async read(entry: Identity): Promise<AssetFiles | undefined> {
    const folder = this.#folder(entry);
    try {
      const found = await retryTransient(() =>
        readdir(folder, { recursive: true, withFileTypes: true }),
      );
      const count = found.filter((item) => !item.isDirectory()).length;
      if (count !== entry.files.length || found.some((item) => item.isSymbolicLink())) {
        return undefined;
      }
      const files = new Map<string, Uint8Array>();
      for (const { path, digest } of entry.files) {
        const content = await retryTransient(() => readFile(join(folder, path)));
        if (digestBytes(content) !== digest) return undefined;
        files.set(path, content);
      }
      return files;
    } catch {
      return undefined;
    }
  }

  async write(asset: ResolvedAsset): Promise<void> {
    const { source, fileDigests } = asset;
    const { name, version } = asset.manifest.metadata;
    const manifest = { name, version, digest: asset.manifestDigest };
    await this.store({ source, files: fileDigests, manifest }, asset.files);
  }

  /** Store files under the identity they claim to have. Reading them checks it. */
  async store(entry: Identity, files: AssetFiles): Promise<void> {
    if (await this.read(entry)) return;
    const folder = this.#folder(entry);
    const temporary = temporaryPath(folder);
    try {
      for (const [path, content] of files) {
        const target = join(temporary, ...path.split("/"));
        if (!target.startsWith(temporary + sep)) throw new Error(`unexpected path ${path}`);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      // Whatever is there did not match its digests, so it is damaged.
      await rm(folder, { recursive: true, force: true });
      try {
        await retryTransient(() => rename(temporary, folder));
      } catch (error) {
        // Another process may have stored the same files in the meantime.
        if (!(await this.read(entry))) throw error;
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
      finishTemporary(temporary);
    }
  }
}

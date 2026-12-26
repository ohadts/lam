import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { ensureImages } from "../engine/apply.js";
import type { EventSink, Runtime } from "../engine/runtime.js";
import type { NetworkGate } from "../net/gate.js";
import {
  finishTemporary,
  removeAbandoned,
  retryTransient,
  temporaryPath,
  writeFileAtomic,
} from "../util/atomic.js";
import { readTextIfExists } from "../util/files.js";
import {
  type ImageRecord,
  ImageRecordSchema,
  mismatch,
  verifyImageArchive,
} from "./image-archive.js";

export type WantedImage = Pick<ImageRecord, "ref" | "digest" | "platform">;

export interface ImageTools {
  runtime: Pick<Runtime, "images">;
  gate: NetworkGate;
  emit: EventSink;
}

export const hexOf = (digest: string): string => digest.slice("sha256:".length);

export async function digestFile(path: string): Promise<{ digest: string; size: number }> {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) {
    hash.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  return { digest: `sha256:${hash.digest("hex")}`, size };
}

/**
 * Make sure that images are here, with the manifests that let another machine recognise them.
 * Afterwards archives can be written without a network.
 */
export async function prepareImages(
  { runtime, gate, emit }: ImageTools,
  wanted: readonly WantedImage[],
): Promise<void> {
  const { images } = runtime;
  await ensureImages(
    { runtime, gate, emit },
    wanted.map((image) => ({ key: image.digest, image })),
  );
  const manifests = new Map(wanted.map((image) => [image.digest, image]));
  await Promise.all(
    [...manifests.values()].map(async ({ ref, digest }) => {
      const manifest =
        (await images.manifest(ref, digest)) ??
        (await gate.request(
          `look up the image ${ref}`,
          ({ signal }) => images.manifest(ref, digest, { fetch: true, signal }),
          ref,
        ));
      if (!manifest) throw mismatch(`the manifest of ${ref} does not have the locked digest`);
    }),
  );
}

/** Write the archive of an image, downloading the image first when it is missing. */
export async function archiveImage(
  tools: ImageTools,
  { ref, digest, platform }: WantedImage,
  path: string,
): Promise<ImageRecord> {
  const { images } = tools.runtime;
  await prepareImages(tools, [{ ref, digest, platform }]);
  const manifest = (await images.manifest(ref, digest))!;
  await images.save(ref, digest, path);
  const text = Buffer.from(manifest).toString("utf8");
  const record = { ref, digest, platform, manifest: text, archive: await digestFile(path) };
  // Better now than on the machine that has to rely on it.
  await verifyImageArchive(path, record, images.archiveName(ref, digest));
  return record;
}

/** Compare an archive with its record and with the locked image. Imports nothing. */
export async function checkArchive(
  { images }: Pick<Runtime, "images">,
  path: string,
  record: ImageRecord,
): Promise<void> {
  const { digest, size } = await digestFile(path);
  if (digest !== record.archive.digest || size !== record.archive.size) {
    throw mismatch(`the archive of ${record.ref} was changed`);
  }
  await verifyImageArchive(path, record, images.archiveName(record.ref, record.digest));
}

/** Hand a checked archive to Docker, and confirm that the locked image is there afterwards. */
export async function importArchive(
  { images }: Pick<Runtime, "images">,
  path: string,
  { ref, digest, manifest }: ImageRecord,
): Promise<void> {
  await images.storeManifest(digest, Buffer.from(manifest));
  await images.load(path);
  const found = await images.locate(ref, digest);
  if (found.status === "missing") throw mismatch(`Docker did not take the image ${ref}`);
}

export interface CachedImage {
  /** Digest of the platform manifest, from the name of the file. */
  digest: string;
  size: number;
  /** Missing when the file next to the archive cannot be read. */
  record: ImageRecord | undefined;
}

/** Archives of images below `~/.lam/cache/images`, each with a record next to it. */
export class ImageCache {
  readonly #dir: string;

  constructor(cacheDir: string) {
    this.#dir = join(cacheDir, "images");
  }

  pathOf(digest: string): string {
    return join(this.#dir, `${hexOf(digest)}.tar`);
  }

  async read(digest: string): Promise<ImageRecord | undefined> {
    return readRecord(this.pathOf(digest), digest);
  }

  async list(): Promise<CachedImage[]> {
    const names = await readdir(this.#dir).catch(() => []);
    const digests = names.flatMap((name) => /^([0-9a-f]{64})\.tar$/.exec(name)?.[1] ?? []);
    return Promise.all(
      digests.sort().map(async (hex) => {
        const digest = `sha256:${hex}`;
        const { size } = await stat(this.pathOf(digest));
        return { digest, size, record: await this.read(digest) };
      }),
    );
  }

  /** Returns false when the archive was there already. */
  async save(tools: ImageTools, image: WantedImage): Promise<boolean> {
    const path = this.pathOf(image.digest);
    const known = await this.read(image.digest);
    const found = await stat(path).catch(() => undefined);
    if (known && found?.size === known.archive.size) return false;
    await mkdir(this.#dir, { recursive: true });
    await removeAbandoned(this.#dir);
    const temporary = temporaryPath(path);
    try {
      const record = await archiveImage(tools, image, temporary);
      await retryTransient(() => rename(temporary, path));
      await writeFileAtomic(recordPath(path), `${JSON.stringify(record, null, 2)}\n`);
    } finally {
      await rm(temporary, { force: true });
      finishTemporary(temporary);
    }
    return true;
  }

  async remove(digest: string): Promise<void> {
    const path = this.pathOf(digest);
    await rm(path, { force: true });
    await rm(recordPath(path), { force: true });
  }
}

const recordPath = (archive: string): string => archive.replace(/(\.tar)?$/, ".json");

/** The record next to an archive, or undefined when it is missing or damaged. */
export async function readRecord(
  archive: string,
  digest?: string,
): Promise<ImageRecord | undefined> {
  const text = await readTextIfExists(recordPath(archive));
  if (text === undefined) return undefined;
  try {
    const record = ImageRecordSchema.parse(JSON.parse(text));
    return digest === undefined || record.digest === digest ? record : undefined;
  } catch {
    return undefined;
  }
}

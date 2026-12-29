import { createHash } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { LamError } from "../errors/lam-error.js";
import { type LockEntry, type ResolvedAsset, sortedFiles } from "../resolve/asset.js";
import { HELPER_IMAGE } from "../engine/data.js";
import { specFile } from "../resolve/api-descriptions.js";
import type { ManifestCache } from "../resolve/manifest-cache.js";
import {
  AssetName,
  Digest,
  NonEmpty,
  Platform,
  RelativePath,
  SemVer,
  strict,
} from "../schema/common.js";
import type { LockFile } from "../schema/machine-files.js";
import { finishTemporary, retryTransient, temporaryPath, writeFileAtomic } from "../util/atomic.js";
import { digestBytes, digestData } from "../util/digest.js";
import { type TarSource, readTar, writeTar } from "../util/tar.js";
import { variantFor } from "../resolve/platform.js";
import { type ImageRecord, ImageRecordSchema, mismatch } from "./image-archive.js";
import { type ImageTools, type WantedImage, archiveImage, hexOf } from "./image-cache.js";

const INVENTORY = "bundle.json";
const LOCK = "lam.lock";
const MAX_INVENTORY = 16 * 1024 * 1024;

const BundledAsset = strict({
  source: z.enum(["builtin", "git", "npm"]),
  manifest: strict({ name: AssetName, version: SemVer, digest: Digest }),
  files: z.array(strict({ path: RelativePath, digest: Digest })).min(1),
});

/**
 * First file of a bundle. It lists everything else by content, so the names of files inside a
 * bundle are never used as paths. It grants no trust: the receiving CLI compares assets with
 * lam.lock and with its own release index.
 */
const BundleSchema = strict({
  bundleVersion: z.literal(1),
  project: NonEmpty,
  platforms: z.array(Platform).min(1),
  files: z.array(strict({ name: NonEmpty, digest: Digest, size: z.int().min(0) })),
  images: z.array(ImageRecordSchema),
  assets: z.array(BundledAsset),
  specs: z.array(Digest),
});
export type Bundle = z.output<typeof BundleSchema>;

const imageName = (digest: string): string => `images/${hexOf(digest)}.tar`;
const contentName = (digest: string): string => `content/${hexOf(digest)}`;

export interface BundleInput {
  project: string;
  /** Folder of downloaded API descriptions. */
  specsDir: string;
  lockText: string;
  platforms: string[];
  images: readonly WantedImage[];
  /** Locked assets. Those of the project itself travel in its repository. */
  assets: Iterable<ResolvedAsset>;
  specs: readonly string[];
}

/** Write a bundle to `path`, which may exist. */
export async function writeBundle(
  tools: ImageTools,
  input: BundleInput,
  path: string,
): Promise<Bundle> {
  await mkdir(dirname(path), { recursive: true });
  const work = temporaryPath(path);
  await mkdir(work);
  try {
    const sources = new Map<string, TarSource>();
    const add = (name: string, content: Uint8Array) => sources.set(name, { name, content });
    add(LOCK, Buffer.from(input.lockText));
    const assets = new Map<string, z.input<typeof BundledAsset>>();
    for (const { source, manifest, manifestDigest, files, fileDigests } of input.assets) {
      if (source === "file") continue;
      const { name, version } = manifest.metadata;
      for (const { path, digest } of fileDigests) add(contentName(digest), files.get(path)!);
      const identity = { name, version, digest: manifestDigest };
      const entry = { source, manifest: identity, files: fileDigests };
      assets.set(digestData(entry), entry);
    }
    for (const digest of new Set(input.specs)) {
      add(contentName(digest), await readFile(specFile(input.specsDir, digest)));
    }
    const images: ImageRecord[] = [];
    for (const image of input.images) {
      if (images.some(({ digest }) => digest === image.digest)) continue;
      const file = join(work, `${hexOf(image.digest)}.tar`);
      const record = await archiveImage(tools, image, file);
      const name = imageName(image.digest);
      sources.set(name, { name, file, size: record.archive.size });
      images.push(record);
    }
    const files = [...sources.values()].map((source) => {
      if ("content" in source) {
        const { name, content } = source;
        return { name, digest: digestBytes(content), size: content.length };
      }
      const { archive } = images.find(({ digest }) => imageName(digest) === source.name)!;
      return { name: source.name, ...archive };
    });
    const bundle = BundleSchema.parse({
      bundleVersion: 1,
      project: input.project,
      platforms: input.platforms,
      files,
      images,
      assets: [...assets.values()],
      specs: [...new Set(input.specs)],
    });
    const target = join(work, "bundle.tar");
    const inventory = Buffer.from(`${JSON.stringify(bundle, null, 2)}\n`);
    await writeTar(target, [{ name: INVENTORY, content: inventory }, ...sources.values()]);
    await retryTransient(() => rename(target, path));
    return bundle;
  } finally {
    await rm(work, { recursive: true, force: true });
    finishTemporary(work);
  }
}

const invalid = (what: string): LamError =>
  new LamError("LAM_E_ARCHIVE_INVALID", `this is not a complete bundle: ${what}`);

/** An unpacked bundle. Every file has the content its inventory names; nothing is trusted yet. */
export interface OpenBundle {
  bundle: Bundle;
  lockText: string;
  imagePath: (digest: string) => string;
  content: (digest: string) => Promise<Buffer>;
}

/** Unpack a bundle into an empty folder. */
export async function openBundle(path: string, dir: string): Promise<OpenBundle> {
  let bundle: Bundle | undefined;
  const expected = new Map<string, { digest: string; size: number }>();
  await mkdir(join(dir, "images"), { recursive: true });
  await mkdir(join(dir, "content"), { recursive: true });
  await readTar(path, async ({ name, type, size }) => {
    if (type !== "file") throw invalid(`it contains ${name}, which is not a plain file`);
    if (!bundle) {
      if (name !== INVENTORY || size > MAX_INVENTORY) throw invalid(`${INVENTORY} is missing`);
      const chunks: Buffer[] = [];
      return {
        write: (chunk) => void chunks.push(Buffer.from(chunk)),
        end() {
          bundle = parseInventory(Buffer.concat(chunks));
          for (const file of bundle.files) expected.set(file.name, file);
        },
      };
    }
    const wanted = expected.get(name);
    if (!wanted) throw invalid(`${name} is not in its inventory, or is there twice`);
    expected.delete(name);
    if (size !== wanted.size) throw mismatch(`${name} in the bundle was changed`);
    // The inventory only allows names made of digests.
    const output = await open(join(dir, ...name.split("/")), "wx", 0o600);
    const hash = createHash("sha256");
    return {
      async write(chunk) {
        hash.update(chunk);
        for (let start = 0; start < chunk.length;) {
          start += (await output.write(chunk, start)).bytesWritten;
        }
      },
      async end() {
        await output.close();
        if (`sha256:${hash.digest("hex")}` !== wanted.digest) {
          throw mismatch(`${name} in the bundle was changed`);
        }
      },
    };
  });
  if (!bundle) throw invalid(`${INVENTORY} is missing`);
  const [missing] = expected.keys();
  if (missing !== undefined) throw invalid(`${missing} is missing`);
  return {
    bundle,
    lockText: await readFile(join(dir, LOCK), "utf8"),
    imagePath: (digest) => join(dir, ...imageName(digest).split("/")),
    content: (digest) => readFile(join(dir, ...contentName(digest).split("/"))),
  };
}

function parseInventory(bytes: Buffer): Bundle {
  let data: unknown;
  try {
    data = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw invalid(`${INVENTORY} is not JSON`);
  }
  const version = (data as { bundleVersion?: unknown } | null)?.bundleVersion;
  if (typeof version === "number" && version > 1) {
    throw new LamError("LAM_E_VERSION_UNSUPPORTED", "the bundle was made by a newer lamctl");
  }
  const { success, data: bundle, error } = BundleSchema.safeParse(data);
  if (!success) {
    const [issue] = error.issues;
    throw invalid(`${INVENTORY}: ${issue!.path.join(".")}: ${issue!.message}`);
  }
  // Exactly the files that something refers to, under the names their content demands.
  const referenced = new Map<string, string | undefined>([[LOCK, undefined]]);
  for (const { files } of bundle.assets) {
    for (const { digest } of files) referenced.set(contentName(digest), digest);
  }
  for (const digest of bundle.specs) referenced.set(contentName(digest), digest);
  for (const { digest, archive } of bundle.images) {
    referenced.set(imageName(digest), archive.digest);
  }
  const listed = new Set<string>();
  for (const { name, digest } of bundle.files) {
    if (!referenced.has(name)) throw invalid(`its inventory lists ${name}, which nothing uses`);
    if (listed.has(name)) throw invalid(`its inventory lists ${name} twice`);
    listed.add(name);
    const wanted = referenced.get(name);
    if (wanted !== undefined && wanted !== digest) {
      throw invalid(`its inventory contradicts itself about ${name}`);
    }
  }
  for (const name of referenced.keys()) {
    if (!listed.has(name)) throw invalid(`its inventory lacks ${name}`);
  }
  return bundle;
}

/**
 * Put the assets and API descriptions of a bundle where a resolver can check them, which compares
 * them with lam.lock and the release index of this CLI.
 */
export async function stageBundle(
  { bundle, content }: OpenBundle,
  { cache, specsDir }: { cache: ManifestCache; specsDir: string },
): Promise<void> {
  for (const digest of bundle.specs) {
    await writeFileAtomic(specFile(specsDir, digest), await content(digest));
  }
  for (const asset of bundle.assets) {
    const files = new Map<string, Uint8Array>();
    for (const { path, digest } of asset.files) files.set(path, await content(digest));
    const entry: Pick<LockEntry, "source" | "manifest" | "files"> = {
      source: asset.source,
      manifest: asset.manifest,
      files: sortedFiles(asset.files),
    };
    await cache.store(entry, files);
  }
}

/**
 * The images of a bundle this machine needs. Everything in the bundle has to belong to the lock,
 * and nothing the enabled instances use may be missing.
 */
export function bundledImages(
  { images, assets, platforms, specs }: Bundle,
  lock: LockFile,
  { names, platform }: { names: readonly string[]; platform: string },
): ImageRecord[] {
  const entries = Object.values(lock.assets);
  const locked = new Set(
    entries.map(({ source, manifest, files }) =>
      digestData({ source, manifest, files: sortedFiles(files) }),
    ),
  );
  const foreign = (what: string): LamError =>
    new LamError("LAM_E_LOCK_MISMATCH", `the bundle contains ${what}, which is not in lam.lock`, {
      hint: "use the bundle with the version of the project it was made from",
    });
  for (const { source, manifest, files } of assets) {
    if (locked.has(digestData({ source, manifest, files: sortedFiles(files) }))) continue;
    throw foreign(`the asset ${manifest.name} ${manifest.version}`);
  }
  const known = new Set(entries.flatMap((entry) => entry.specs?.map(({ digest }) => digest) ?? []));
  if (specs.some((digest) => !known.has(digest))) throw foreign("an API description");
  const allowed = new Set(
    [HELPER_IMAGE, ...entries.flatMap((entry) => Object.values(entry.images))].flatMap(
      ({ ref, digests }) => Object.entries(digests).map((item) => [ref, ...item].join(" ")),
    ),
  );
  for (const { ref, platform: made, digest } of images) {
    if (!allowed.has([ref, made, digest].join(" "))) throw foreign(`the image ${ref} for ${made}`);
  }

  if (!platforms.includes(platform)) {
    throw new LamError(
      "LAM_E_PLATFORM_UNSUPPORTED",
      `the bundle is for ${platforms.join(", ")}, but Docker runs ${platform} here`,
      { hint: "create it with lamctl bundle --all-platforms" },
    );
  }
  const wanted = new Set(
    entries.flatMap((entry) =>
      Object.values(entry.images).map(({ digests }) => variantFor(digests, platform)?.digest),
    ),
  );
  const own = images.filter((image) => image.platform === platform || wanted.has(image.digest));
  for (const name of names) {
    for (const { ref, digests } of Object.values(lock.assets[name]!.images)) {
      const needed = variantFor(digests, platform)?.digest;
      if (own.some(({ digest }) => digest === needed)) continue;
      throw invalid(`the image ${ref} for ${name} is missing`);
    }
  }
  return own;
}

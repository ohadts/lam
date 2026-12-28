import { createHash } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { LamError } from "../errors/lam-error.js";
import { Digest, NonEmpty, Platform, strict } from "../schema/common.js";
import { digestBytes } from "../util/digest.js";
import { readTar } from "../util/tar.js";

/**
 * What travels with an archive of `docker save` (specs/03 §2). The platform manifest is the exact
 * text from the registry: its hash is the digest in lam.lock, and it names the configuration.
 */
export const ImageRecordSchema = strict({
  ref: NonEmpty,
  digest: Digest,
  platform: Platform,
  manifest: NonEmpty,
  archive: strict({ digest: Digest, size: z.int().min(1) }),
});
export type ImageRecord = z.output<typeof ImageRecordSchema>;

const RegistryManifest = z.looseObject({
  config: z.looseObject({ digest: Digest }),
  layers: z.array(z.looseObject({ digest: Digest })).default([]),
});
const SavedManifest = z
  .array(
    z.looseObject({
      Config: z.string(),
      RepoTags: z.array(z.string()).nullish(),
      Layers: z.array(z.string()),
    }),
  )
  .length(1);
const Index = z.looseObject({
  manifests: z.array(
    z.looseObject({
      digest: Digest,
      annotations: z.record(z.string(), z.string()).optional(),
    }),
  ),
});
const Configuration = z.looseObject({
  os: z.string(),
  architecture: z.string(),
  rootfs: z.looseObject({ diff_ids: z.array(Digest) }),
});

/** Largest configuration, manifest or index that is looked at. */
const MAX_JSON = 4 * 1024 * 1024;
const BLOB = /^blobs\/sha256\/([0-9a-f]{64})$/;

export const mismatch = (what: string): LamError =>
  new LamError("LAM_E_DIGEST_MISMATCH", `${what}. Nothing was imported`, {
    hint: "the file is damaged or was changed; get it again from its source",
  });

/** The manifest an archive has to match, after comparing it with the locked digest. */
function lockedManifest({ ref, digest, manifest }: ImageRecord): z.output<typeof RegistryManifest> {
  if (digestBytes(Buffer.from(manifest)) !== digest) {
    throw mismatch(`the manifest of ${ref} does not have the locked digest`);
  }
  return parsed(RegistryManifest, manifest, `the manifest of ${ref}`);
}

function parsed<Schema extends z.ZodType>(
  schema: Schema,
  text: string | Buffer | undefined,
  what: string,
): z.output<Schema> {
  try {
    if (text !== undefined) return schema.parse(JSON.parse(String(text)));
  } catch {
    // Reported below.
  }
  throw mismatch(`${what} is missing or not valid`);
}

/**
 * Check an archive before Docker sees it: its bytes, that it holds exactly the locked image, and
 * that it sets no name but `name`, so that it cannot replace other images of the user.
 */
export async function verifyImageArchive(
  path: string,
  record: ImageRecord,
  name: string,
): Promise<void> {
  const { ref, platform } = record;
  const locked = lockedManifest(record);
  const digests = new Map<string, string>();
  const links = new Map<string, string>();
  const small = new Map<string, Buffer>();
  await readTar(path, (item) => {
    const { name: file, type, size, link } = item;
    const normal = posix.normalize(file);
    if (posix.isAbsolute(normal) || /^\.\.(\/|$)/.test(normal) || file.includes("\\")) {
      throw new LamError("LAM_E_PATH_ESCAPE", `the archive of ${ref} contains the path ${file}`);
    }
    if (type === "link") links.set(normal, posix.join(posix.dirname(normal), link));
    if (type !== "file") return undefined;
    if (digests.has(normal)) throw mismatch(`the archive of ${ref} contains ${file} twice`);
    digests.set(normal, "");
    const hash = createHash("sha256");
    const chunks: Buffer[] = [];
    return {
      write(chunk) {
        hash.update(chunk);
        if (size <= MAX_JSON) chunks.push(Buffer.from(chunk));
      },
      end() {
        const digest = `sha256:${hash.digest("hex")}`;
        const expected = BLOB.exec(normal)?.[1];
        if (expected !== undefined && digest !== `sha256:${expected}`) {
          throw mismatch(`a part of the image ${ref} was changed`);
        }
        digests.set(normal, digest);
        const content = size <= MAX_JSON ? Buffer.concat(chunks) : undefined;
        // Layers start with a file header or a compression marker, JSON with a brace.
        if (content && /^[\s[{]/.test(content.toString("latin1", 0, 1))) small.set(normal, content);
      },
    };
  });

  const [saved] = parsed(SavedManifest, small.get("manifest.json"), `the archive index of ${ref}`);
  if (digests.get(posix.normalize(saved!.Config)) !== locked.config.digest) {
    throw mismatch(`the archive does not contain the image locked for ${ref}`);
  }
  const { rootfs, ...built } = parsed(
    Configuration,
    small.get(posix.normalize(saved!.Config)),
    `the configuration of ${ref}`,
  );
  if (`${built.os}/${built.architecture}` !== platform) {
    throw mismatch(`the image ${ref} is for ${built.os}/${built.architecture}, not ${platform}`);
  }
  const { Layers: layers } = saved!;
  const intact = layers.map((layer, index) => {
    const file = posix.normalize(layer);
    const digest = digests.get(links.get(file) ?? file);
    // Depending on the image store, layers are saved as they were built or as they were pulled.
    return (
      digest !== undefined &&
      [rootfs.diff_ids[index], locked.layers[index]?.digest].includes(digest)
    );
  });
  if (layers.length !== rootfs.diff_ids.length || intact.includes(false)) {
    throw mismatch(`a layer of the image ${ref} is missing or was changed`);
  }

  const names = [...(saved!.RepoTags ?? [])];
  const legacy = small.get("repositories");
  if (legacy) {
    const repositories = parsed(
      z.record(z.string(), z.record(z.string(), z.string())),
      legacy,
      ref,
    );
    for (const [repository, tags] of Object.entries(repositories)) {
      names.push(...Object.keys(tags).map((tag) => `${repository}:${tag}`));
    }
  }
  if (digests.has("index.json")) {
    const index = parsed(Index, small.get("index.json"), `the index of ${ref}`);
    for (const { digest, annotations = {} } of index.manifests) {
      const given = annotations["io.containerd.image.name"];
      if (given !== undefined) names.push(given);
      checkBlob(digest, 0);
    }
  }
  if (names.length === 0 || names.some((item) => item !== name)) {
    throw mismatch(`the archive of ${ref} would set other image names: ${names.join(", ")}`);
  }

  /** Every manifest in the archive has to lead to the locked configuration. */
  function checkBlob(digest: string, depth: number): void {
    const file = `blobs/${digest.replace(":", "/")}`;
    const nested = Index.safeParse(jsonOf(small.get(file)));
    if (nested.success && depth < 2) {
      const present = nested.data.manifests.filter((item) =>
        digests.has(`blobs/${item.digest.replace(":", "/")}`),
      );
      if (present.length === 0) throw mismatch(`the archive of ${ref} is incomplete`);
      for (const item of present) checkBlob(item.digest, depth + 1);
      return;
    }
    const manifest = RegistryManifest.safeParse(jsonOf(small.get(file)));
    if (!manifest.success || manifest.data.config.digest !== locked.config.digest) {
      throw mismatch(`the archive does not contain the image locked for ${ref}`);
    }
  }
}

function jsonOf(content: Buffer | undefined): unknown {
  try {
    return content && (JSON.parse(content.toString("utf8")) as unknown);
  } catch {
    return undefined;
  }
}

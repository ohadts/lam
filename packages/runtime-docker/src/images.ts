import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type ImageOps, LamError, type LocatedImage, writeFileAtomic } from "@lam/core";
import { type Docker, lastLines } from "./docker.js";

const sha256 = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Name without tag and digest: `localhost:5000/a/b:1@sha256:…` → `localhost:5000/a/b`. */
export function repositoryOf(ref: string): string {
  return ref.replace(/@.*$/, "").replace(/:[^:/]*$/, "");
}

/**
 * Name lamctl gives an image so that it survives `docker save` and `docker load`: neither kind of
 * image store finds an image by its registry digest after that (ADR-122).
 */
export function localName(ref: string, digest: string): string {
  const repository = repositoryOf(ref).toLowerCase().replaceAll(":", "-");
  return `lam.local/${repository}:${digest.replace("sha256:", "")}`;
}

interface Manifest {
  manifests?: { digest: string; platform?: { os: string; architecture: string } }[];
  config?: { digest: string };
}

/** Where a container gets its image from, resolved by content and never by tag alone. */
export class DockerImages implements ImageOps {
  readonly #docker: Docker;
  readonly #cacheDir: string;

  /** `cacheDir` keeps manifests, which link the locked digest to the content of an image. */
  constructor(docker: Docker, cacheDir: string) {
    this.#docker = docker;
    this.#cacheDir = cacheDir;
  }

  async resolve(ref: string, signal?: AbortSignal): Promise<Record<string, string>> {
    const bytes = await this.#fetchManifest(ref, signal);
    const manifest = parseManifest(bytes, ref);
    if (manifest.manifests) {
      return Object.fromEntries(
        manifest.manifests
          .filter(({ platform }) => platform && platform.os !== "unknown")
          // A later variant, such as arm/v6 after arm/v7, does not replace the first.
          .reverse()
          .map(({ platform, digest }) => [`${platform!.os}/${platform!.architecture}`, digest]),
      );
    }
    // A single image names its platform only in its configuration.
    const { exitCode, stdout } = await this.#docker.try(
      [
        ...["buildx", "imagetools", "inspect", ref],
        ...["--format", "{{.Image.OS}}/{{.Image.Architecture}}"],
      ],
      signal ? { signal } : {},
    );
    const platform = exitCode === 0 ? stdout.trim() : "";
    if (!/^[a-z0-9]+\/[a-z0-9]+$/.test(platform)) {
      throw new LamError("LAM_E_FETCH_FAILED", `cannot tell which platform ${ref} is for`);
    }
    return { [platform]: sha256(bytes) };
  }

  async locate(ref: string, digest: string): Promise<LocatedImage> {
    const reference = `${repositoryOf(ref)}@${digest}`;
    const name = localName(ref, digest);
    const [direct, loaded] = await Promise.all([this.#idOf(reference), this.#idOf(name)]);
    if (direct !== undefined) return { status: "present", reference };
    if (loaded === undefined) return { status: "missing" };
    // The containerd store identifies an image by its manifest. If that is the locked one, the
    // content is right. Otherwise compare the configuration, which names every layer.
    if (loaded === digest || (await this.#hasConfigOf(loaded, digest, ref))) {
      return { status: "present", reference: loaded };
    }
    throw new LamError(
      "LAM_E_DIGEST_MISMATCH",
      `the local image ${name} does not have the content locked for ${ref}`,
      { hint: `remove it with docker rmi ${name} and run the command again` },
    );
  }

  async pull(
    ref: string,
    digest: string,
    onProgress: (text: string) => void = () => undefined,
    signal?: AbortSignal,
  ): Promise<void> {
    const reference = `${repositoryOf(ref)}@${digest}`;
    const process = this.#docker.spawn(["pull", reference], {
      stdin: "ignore",
      all: true,
      ...this.#docker.cancelledBy(signal),
    });
    let output = "";
    for await (const line of process.iterable({ from: "all" })) {
      output += `${line}\n`;
      if (/pulling from|pull complete|download complete|already exists/i.test(line))
        onProgress(line.trim());
    }
    const { exitCode } = await process;
    if (exitCode !== 0) throw fetchFailed(ref, output);
    // Needed only to recognise the image after save and load, so a failure is no problem here.
    await this.manifest(ref, digest, { fetch: true, ...(signal ? { signal } : {}) }).catch(
      () => undefined,
    );
  }

  archiveName(ref: string, digest: string): string {
    return localName(ref, digest);
  }

  async save(ref: string, digest: string, path: string): Promise<void> {
    const found = await this.locate(ref, digest);
    if (found.status === "missing") {
      throw new LamError("LAM_E_OFFLINE_REQUIRED", `the image ${ref} is not available locally`);
    }
    const name = this.archiveName(ref, digest);
    await this.#docker.run(["tag", found.reference, name]);
    await this.#docker.run(["image", "save", "--output", path, name]);
  }

  async load(path: string): Promise<void> {
    await this.#docker.run(["image", "load", "--quiet", "--input", path]);
  }

  /** ID of a local image: a manifest digest in the containerd store, else a config digest. */
  async #idOf(reference: string): Promise<string | undefined> {
    const args = ["image", "inspect", "--format", "{{.Id}}", reference];
    const { exitCode, stdout, stderr } = await this.#docker.try(args);
    if (exitCode === 0) return stdout.trim();
    if (/no such image/i.test(stderr)) return undefined;
    throw this.#docker.failure(args, stderr);
  }

  async #hasConfigOf(id: string, digest: string, ref: string): Promise<boolean> {
    const manifest = await this.manifest(ref, digest);
    const wanted = manifest && parseManifest(manifest, ref).config?.digest;
    if (wanted === undefined) return false;
    return id === wanted || (await this.#configOf(id)) === wanted;
  }

  /** Digest of the configuration of an image in the containerd store, which only `save` reveals. */
  async #configOf(id: string): Promise<string | undefined> {
    // The ID covers the configuration, so the answer never changes.
    const path = join(this.#cacheDir, "configs", id.replace("sha256:", ""));
    const known = await readFile(path, "utf8").catch(() => undefined);
    if (known !== undefined) return known.trim();
    const bytes = await this.#readFromArchive(id);
    const config = bytes && /"Config":\s*"(?:blobs\/sha256\/)?([0-9a-f]{64})/.exec(bytes)?.[1];
    if (!config) return undefined;
    await writeFileAtomic(path, `sha256:${config}\n`);
    return `sha256:${config}`;
  }

  /** `manifest.json` from the archive of an image, without keeping the archive. */
  async #readFromArchive(id: string): Promise<string | undefined> {
    const process = this.#docker.spawn(["image", "save", id], {
      stdin: "ignore",
      encoding: "buffer",
      buffer: false,
    });
    let content: string | undefined;
    const reader = new TarReader("manifest.json");
    for await (const chunk of process.iterable({ from: "stdout", binary: true })) {
      content ??= reader.push(chunk);
    }
    const { exitCode } = await process;
    return exitCode === 0 ? content : undefined;
  }

  #manifestPath(digest: string): string {
    return join(this.#cacheDir, "manifests", `${digest.replace("sha256:", "")}.json`);
  }

  async manifest(
    ref: string,
    digest: string,
    { fetch = false, signal }: { fetch?: boolean; signal?: AbortSignal } = {},
  ): Promise<Uint8Array | undefined> {
    const cached = await readFile(this.#manifestPath(digest)).catch(() => undefined);
    if (cached && sha256(cached) === digest) return cached;
    if (!fetch) return undefined;
    const bytes = await this.#fetchManifest(`${repositoryOf(ref)}@${digest}`, signal);
    if (sha256(bytes) !== digest) return undefined;
    await this.storeManifest(digest, bytes);
    return bytes;
  }

  async storeManifest(digest: string, manifest: Uint8Array): Promise<void> {
    if (sha256(manifest) !== digest) throw new Error("the manifest does not have this digest");
    await writeFileAtomic(this.#manifestPath(digest), manifest);
  }

  /** The exact bytes the registry stores, because their hash is the digest. */
  async #fetchManifest(ref: string, signal?: AbortSignal): Promise<Uint8Array> {
    const result = await this.#docker.spawn(["buildx", "imagetools", "inspect", "--raw", ref], {
      stdin: "ignore",
      encoding: "buffer",
      stripFinalNewline: false,
      ...this.#docker.cancelledBy(signal),
    });
    signal?.throwIfAborted();
    if (result.exitCode === 0) return result.stdout;
    throw fetchFailed(ref, Buffer.from(result.stderr ?? []).toString());
  }
}

function parseManifest(bytes: Uint8Array, ref: string): Manifest {
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8")) as Manifest;
  } catch (cause) {
    throw new LamError("LAM_E_FETCH_FAILED", `the registry sent no manifest for ${ref}`, { cause });
  }
}

function fetchFailed(ref: string, output: string): LamError {
  const missing = /not found|manifest unknown|does not exist|denied|unauthorized/i.test(output);
  const noBuildx = /is not a docker command|unknown (command|flag)/i.test(output);
  return new LamError(
    noBuildx ? "LAM_E_RUNTIME_UNAVAILABLE" : "LAM_E_FETCH_FAILED",
    `cannot get the image ${ref}: ${lastLines(output, 2)}`,
    noBuildx
      ? { hint: "install the Docker buildx plugin, which lamctl uses to read image digests" }
      : missing
        ? { hint: "check the name and version; for a private registry, run docker login first" }
        : {},
  );
}

const BLOCK = 512;

/** Picks one small file out of a tar stream and skips the rest. */
export class TarReader {
  readonly #name: string;
  #pending = Buffer.alloc(0);
  #skip = 0;

  constructor(name: string) {
    this.#name = name;
  }

  /** Returns the content once it is complete. */
  push(chunk: Uint8Array): string | undefined {
    let data = Buffer.from(chunk);
    if (this.#skip > 0) {
      const skipped = Math.min(this.#skip, data.length);
      this.#skip -= skipped;
      data = data.subarray(skipped);
    }
    this.#pending = Buffer.concat([this.#pending, data]);
    while (this.#pending.length >= BLOCK) {
      const header = this.#pending.subarray(0, BLOCK);
      const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
      const size = parseInt(header.subarray(124, 136).toString("latin1").trim(), 8) || 0;
      const total = BLOCK + Math.ceil(size / BLOCK) * BLOCK;
      if (name === this.#name) {
        if (this.#pending.length < BLOCK + size) return undefined;
        return this.#pending.subarray(BLOCK, BLOCK + size).toString("utf8");
      }
      this.#skip = Math.max(0, total - this.#pending.length);
      this.#pending = this.#pending.subarray(Math.min(total, this.#pending.length));
    }
    return undefined;
  }
}

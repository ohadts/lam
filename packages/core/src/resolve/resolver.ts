import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import semver from "semver";
import { LamError } from "../errors/lam-error.js";
import type { NetworkGate } from "../net/gate.js";
import { type Selector, parseAssetRef } from "../refs/asset-ref.js";
import type { ReleaseIndex } from "../schema/machine-files.js";
import { digestData } from "../util/digest.js";
import { pathKind } from "../util/files.js";
import { closest } from "../util/suggest.js";
import { ApiDescriptions } from "./api-descriptions.js";
import {
  type LockEntry,
  type ResolvedAsset,
  loadAsset,
  matchesLock,
  sortedFiles,
} from "./asset.js";
import { type AssetFiles, DiskTree, MemoryTree } from "./file-tree.js";
import type { ManifestCache } from "./manifest-cache.js";
import type { AssetSummary, RegistrySource, ReleaseSource, RemoteAsset } from "./sources.js";

const BUILTIN_MANIFEST = "asset.lam.yaml";

export interface ResolverOptions {
  projectDir: string;
  /** Folder of downloaded API descriptions, by default in the project. */
  specsDir?: string | undefined;
  /** Folder with one subfolder per built-in asset. */
  catalogDir: string;
  /** Built-ins of earlier releases this CLI recognises (specs/04 §5). */
  releaseIndex?: ReleaseIndex | undefined;
  releases?: ReleaseSource | undefined;
  registries?: readonly RegistrySource[] | undefined;
  cache: ManifestCache;
  gate: NetworkGate;
}

/** Turns asset references and lock entries into manifests with their files. */
export class Resolver {
  readonly descriptions: ApiDescriptions;
  readonly #options: ResolverOptions;
  readonly #builtins = new Map<string, Promise<ResolvedAsset>>();

  constructor(options: ResolverOptions) {
    this.#options = options;
    this.descriptions = new ApiDescriptions(options);
  }

  async builtinNames(): Promise<string[]> {
    const entries = await readdir(this.#options.catalogDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  }

  async #installed(name: string): Promise<ResolvedAsset | undefined> {
    const folder = join(this.#options.catalogDir, name);
    if ((await pathKind(join(folder, BUILTIN_MANIFEST))) !== "file") return undefined;
    let asset = this.#builtins.get(name);
    if (!asset) {
      const origin = { source: "builtin", label: `built-in asset ${name}` } as const;
      asset = loadAsset(new DiskTree(folder), BUILTIN_MANIFEST, origin);
      this.#builtins.set(name, asset);
    }
    return asset;
  }

  /** Find assets in the installed catalog whose name, title, tags or description match. */
  async search(query = ""): Promise<AssetSummary[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const names = await this.builtinNames();
    const assets = await Promise.all(names.map((name) => this.#installed(name)));
    return assets
      .flatMap((asset) => (asset ? [summarize(asset)] : []))
      .filter(({ name, title, description, tags }) => {
        const text = [name, title, description, ...tags].join(" ").toLowerCase();
        return words.every((word) => text.includes(word));
      });
  }

  /** Resolve a reference as if it were installed now. */
  async resolve(ref: string): Promise<ResolvedAsset> {
    const parsed = parseAssetRef(ref);
    switch (parsed.kind) {
      case "file":
        return this.#file(parsed.path);
      case "named":
        return this.#named(ref, parsed.name, parsed.registry, parsed.selector);
      default:
        throw new LamError(
          "LAM_E_FETCH_FAILED",
          `this version of lam cannot fetch ${parsed.kind} assets yet`,
          { hint: "copy the asset into the project and refer to it as ./path/name.lam.yaml" },
        );
    }
  }

  #file(path: string): Promise<ResolvedAsset> {
    const absolute = resolve(this.#options.projectDir, path);
    const tree = new DiskTree(dirname(absolute), { normalizeText: true });
    return loadAsset(tree, basename(absolute), { source: "file", label: path });
  }

  async #named(
    ref: string,
    name: string,
    registry: string | undefined,
    selector: Selector | undefined,
  ): Promise<ResolvedAsset> {
    const { registries = [], gate } = this.#options;
    if (registry === undefined) {
      const installed = await this.#installed(name);
      if (installed) {
        if (selector?.type !== "manifest") return installed;
        if (selector.value === installed.manifest.metadata.version) return installed;
        return this.#release(name, selector.value);
      }
    } else if (!registries.some((source) => source.name === registry)) {
      throw new LamError("LAM_E_ASSET_NOT_FOUND", `there is no registry named \`${registry}\``, {
        hint: "declare it under registries: in lam.yaml",
      });
    }

    const found = new Map<string, { source: RegistrySource; asset: RemoteAsset }>();
    for (const source of registries) {
      if (registry !== undefined && source.name !== registry) continue;
      const asset = await gate.request(`look up ${name} in registry ${source.name}`, () =>
        source.fetch(name, selector),
      );
      if (asset && !found.has(source.locator)) found.set(source.locator, { source, asset });
    }
    const [match, ...others] = found.values();
    if (match && others.length > 0) {
      const names = [...found.values()].map(({ source }) => `${source.name}/${name}`);
      throw new LamError("LAM_E_AMBIGUOUS_ASSET", `\`${name}\` exists in several registries`, {
        hint: `use one of ${names.join(", ")}`,
      });
    }
    if (match) return loadRemote(match.asset, ref);
    const suggestion = closest(name, await this.builtinNames());
    throw new LamError("LAM_E_ASSET_NOT_FOUND", `there is no asset \`${ref}\``, {
      ...(suggestion === undefined ? {} : { hint: `did you mean \`${suggestion}\`?` }),
    });
  }

  /** A released built-in by version, for `postgres@manifest:1.2.0`. */
  async #release(name: string, version: string): Promise<ResolvedAsset> {
    const release = this.#options.releaseIndex?.assets[name]?.[version];
    if (!release) throw await this.#unknownRelease(name, version, "LAM_E_ASSET_NOT_FOUND");
    const { manifest: digest, files } = release;
    const entry = { source: "builtin", manifest: { name, version, digest }, files } as const;
    return (await this.#loadRelease(entry, true))!;
  }

  /**
   * Load exactly what a lock entry describes. For local files the result may differ from the
   * entry: use `matchesLock`. Returns undefined when something would have to be downloaded and
   * `fetch` is false.
   */
  async locked(
    entry: LockEntry,
    { fetch }: { fetch: boolean },
  ): Promise<ResolvedAsset | undefined> {
    const { name, version } = entry.manifest;
    if (entry.source === "file") {
      const parsed = parseAssetRef(entry.ref);
      if (parsed.kind !== "file") throw changedContent(entry);
      return this.#file(parsed.path);
    }
    if (entry.source === "builtin") {
      const installed = await this.#installed(name);
      if (installed?.manifest.metadata.version === version) {
        if (matchesLock(installed, entry)) return installed;
        throw changedContent(entry);
      }
      // Trust comes from the index shipped with the CLI, never from what the lock claims.
      const release = this.#options.releaseIndex?.assets[name]?.[version];
      if (!release) throw await this.#unknownRelease(name, version, "LAM_E_LOCK_MISMATCH");
      const sameFiles =
        digestData(sortedFiles(release.files)) === digestData(sortedFiles(entry.files));
      if (release.manifest !== entry.manifest.digest || !sameFiles) throw changedContent(entry);
      return this.#loadRelease(entry, fetch);
    }
    return this.#lockedRemote(entry, fetch);
  }

  async #loadRelease(
    entry: Pick<LockEntry, "source" | "manifest" | "files">,
    fetch: boolean,
  ): Promise<ResolvedAsset | undefined> {
    const { cache, gate, releases, releaseIndex } = this.#options;
    const { name, version } = entry.manifest;
    const label = `built-in asset ${name} ${version}`;
    const load = async (files: AssetFiles): Promise<ResolvedAsset> => {
      const tree = new MemoryTree(files);
      const asset = await loadAsset(tree, BUILTIN_MANIFEST, { source: "builtin", label });
      const complete = files.size === entry.files.length;
      if (!complete || !matchesLock(asset, { ...entry } as LockEntry)) throw changedContent(entry);
      return asset;
    };
    const cached = await cache.read(entry);
    if (cached) return load(cached);
    if (!fetch) return undefined;
    const files = await gate.request(`download the ${label}`, () => {
      if (!releases) {
        throw new LamError("LAM_E_FETCH_FAILED", `the ${label} is not in the cache`, {
          hint: "this version of lam cannot download earlier releases yet",
        });
      }
      return releases.fetch(name, version, releaseIndex!.assets[name]![version]!);
    });
    return load(files);
  }

  async #lockedRemote(entry: LockEntry, fetch: boolean): Promise<ResolvedAsset | undefined> {
    const { cache, gate, registries = [] } = this.#options;
    const { source, git, npm, ref } = entry;
    if (source !== "git" && source !== "npm") throw changedContent(entry);
    const locator = { source, ...(git ? { git } : {}), ...(npm ? { npm } : {}) };
    const load = async (files: AssetFiles): Promise<ResolvedAsset> => {
      const manifestPath = [...files.keys()].find((path) => path.endsWith(".lam.yaml")) ?? "";
      const asset = await loadRemote({ ...locator, manifestPath, files }, ref);
      if (!matchesLock(asset, entry)) throw changedContent(entry);
      return asset;
    };
    const cached = await cache.read(entry);
    if (cached) return load(cached);
    if (!fetch) return undefined;
    const parsed = parseAssetRef(ref);
    const registry = parsed.kind === "named" ? parsed.registry : undefined;
    for (const candidate of registries) {
      if (registry !== undefined && candidate.name !== registry) continue;
      const found = await gate.request(`download ${ref}`, () => candidate.fetchLocked(entry));
      if (found) return load(found.files);
    }
    throw new LamError("LAM_E_FETCH_FAILED", `the locked content of ${ref} is not available`);
  }

  async #unknownRelease(
    name: string,
    version: string,
    code: "LAM_E_LOCK_MISMATCH" | "LAM_E_ASSET_NOT_FOUND",
  ): Promise<LamError> {
    const installed = (await this.#installed(name))?.manifest.metadata.version;
    const known = Object.keys(this.#options.releaseIndex?.assets[name] ?? {});
    const newest = [...known, ...(installed === undefined ? [] : [installed])].sort(
      semver.rcompare,
    );
    const newer = newest[0] === undefined || semver.gt(version, newest[0]);
    return new LamError(
      code,
      newer
        ? `built-in asset ${name} ${version} is newer than this version of lam`
        : `built-in asset ${name} ${version} was never released`,
      { hint: newer ? "upgrade lam" : `available: ${newest.join(", ")}` },
    );
  }
}

function loadRemote(remote: RemoteAsset, label: string): Promise<ResolvedAsset> {
  const { files, manifestPath, ...locator } = remote;
  return loadAsset(new MemoryTree(files), manifestPath, { ...locator, label });
}

function changedContent({ manifest, source }: Pick<LockEntry, "manifest" | "source">): LamError {
  return new LamError(
    "LAM_E_LOCK_MISMATCH",
    `the content of ${source} asset ${manifest.name} ${manifest.version} differs from lam.lock`,
    { hint: "restore lam.lock from version control, or remove the entry to lock it again" },
  );
}

function summarize({ manifest }: ResolvedAsset): AssetSummary {
  const { name, version, title, description, tags } = manifest.metadata;
  return {
    name,
    version,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    tags,
    registry: "builtin",
  };
}

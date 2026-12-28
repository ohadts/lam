import { readdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import semver from "semver";
import { LamError } from "../errors/lam-error.js";
import type { NetworkGate } from "../net/gate.js";
import { type AssetRef, type Selector, parseAssetRef } from "../refs/asset-ref.js";
import { parseRegistryLocator } from "../refs/registry.js";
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
import { GitAssets, GitRegistry, summaryOf } from "./git-source.js";
import { NpmAssets, NpmRegistry } from "./npm-source.js";
import type { AssetSummary, GitClient, NpmClient, RegistrySource } from "./sources.js";

const unavailable = (program: string) => (): Promise<never> =>
  Promise.reject(new LamError("LAM_E_COMMAND_FAILED", `${program} is not available here`));
const NO_GIT: GitClient = {
  sync: unavailable("git"),
  refs: () => Promise.resolve(undefined),
  commit: () => Promise.resolve(undefined),
  tree: () => new MemoryTree(new Map()),
};
const NO_NPM: NpmClient = {
  registryOf: () => Promise.resolve(undefined),
  view: unavailable("npm"),
  pack: unavailable("npm"),
  search: unavailable("npm"),
};

const BUILTIN_MANIFEST = "asset.lam.yaml";

export interface ResolverOptions {
  projectDir: string;
  /** Folder of downloaded API descriptions, by default in the project. */
  specsDir?: string | undefined;
  /** Folder with one subfolder per built-in asset. */
  catalogDir: string;
  /** Built-ins of earlier releases this CLI recognises (specs/04 §5). */
  releaseIndex?: ReleaseIndex | undefined;
  /** Where registries live, by name, as in `registries:`. */
  registries?: Readonly<Record<string, string>> | undefined;
  /** Without these, only assets in the caches can be used. */
  git?: GitClient | undefined;
  npm?: NpmClient | undefined;
  /** Called when an older copy of a repository is used for lack of a network. */
  onStale?: ((url: string) => void) | undefined;
  cache: ManifestCache;
  gate: NetworkGate;
}

/** Turns asset references and lock entries into manifests with their files. */
export class Resolver {
  readonly descriptions: ApiDescriptions;
  readonly #options: ResolverOptions;
  readonly #builtins = new Map<string, Promise<ResolvedAsset>>();
  readonly #resolved = new Map<string, Promise<ResolvedAsset>>();
  readonly #git: GitAssets;
  readonly #npm: NpmAssets;
  readonly registries: readonly RegistrySource[];

  constructor(options: ResolverOptions) {
    this.#options = options;
    this.descriptions = new ApiDescriptions(options);
    const { git = NO_GIT, npm = NO_NPM, registries = {}, gate, onStale } = options;
    this.#git = new GitAssets({ git, gate, onStale });
    this.#npm = new NpmAssets(npm, gate);
    this.registries = Object.entries(registries).map(([name, locator]) => {
      const place = parseRegistryLocator(locator);
      return place.type === "git"
        ? new GitRegistry(name, locator, place, this.#git, git)
        : new NpmRegistry(name, locator, place.scope, this.#npm, npm);
    });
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

  /**
   * Find assets whose name, title, tags or description match, in the installed catalog and in all
   * registries. `onError` hears about registries that cannot be searched.
   */
  async search(
    query = "",
    onError: (registry: string, error: LamError) => void = () => undefined,
  ): Promise<AssetSummary[]> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const names = await this.builtinNames();
    const assets = await Promise.all(names.map((name) => this.#installed(name)));
    const remote = await Promise.all(
      this.registries.map(async (registry) => {
        try {
          return await registry.list();
        } catch (error) {
          if (!(error instanceof LamError)) throw error;
          onError(registry.name, error);
          return [];
        }
      }),
    );
    return assets
      .flatMap((asset) => (asset ? [summaryOf(asset, "builtin")] : []))
      .concat(...remote)
      .filter(({ name, title, description, tags }) => {
        const text = [name, title, description, ...tags].join(" ").toLowerCase();
        return words.every((word) => text.includes(word));
      });
  }

  /** Resolve a reference as if it were installed now. Asks for a remote one only once. */
  async resolve(ref: string): Promise<ResolvedAsset> {
    const parsed = parseAssetRef(ref);
    if (parsed.kind === "file") return this.#file(parsed.path);
    const found = this.#resolved.get(ref) ?? this.#remote(ref, parsed);
    this.#resolved.set(ref, found);
    return found;
  }

  #remote(ref: string, parsed: Exclude<AssetRef, { kind: "file" }>): Promise<ResolvedAsset> {
    switch (parsed.kind) {
      case "named":
        return this.#named(ref, parsed.name, parsed.registry, parsed.selector);
      case "git":
        return this.#git.resolve(parsed);
      case "npm":
        return this.#npm.resolve(parsed);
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
    const { registries } = this;
    if (registry === undefined) {
      const installed = await this.#installed(name);
      if (installed) {
        if (selector?.type !== "manifest") return installed;
        if (selector.value === installed.manifest.metadata.version) return installed;
        return this.#release(name, selector.value);
      }
    } else if (!registries.some((source) => source.name === registry)) {
      throw new LamError("LAM_E_ASSET_NOT_FOUND", `there is no registry named \`${registry}\``, {
        hint: `add it with lamctl registry add ${registry} <address>`,
      });
    }

    const found = new Map<string, { source: RegistrySource; asset: ResolvedAsset }>();
    for (const source of registries) {
      if (registry !== undefined && source.name !== registry) continue;
      if (found.has(source.locator)) continue;
      const asset = await source.fetch(name, selector);
      if (asset) found.set(source.locator, { source, asset });
    }
    const [match, ...others] = found.values();
    if (match && others.length > 0) {
      const names = [...found.values()].map(({ source }) => `${source.name}/${name}`);
      throw new LamError("LAM_E_AMBIGUOUS_ASSET", `\`${name}\` exists in several registries`, {
        hint: `use one of ${names.join(", ")}`,
      });
    }
    if (match) return match.asset;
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
    const { cache, releaseIndex } = this.#options;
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
    return load(await this.#npm.release(name, releaseIndex!.assets[name]![version]!));
  }

  async #lockedRemote(entry: LockEntry, fetch: boolean): Promise<ResolvedAsset | undefined> {
    const { source, git, npm, ref } = entry;
    const cached = await this.#options.cache.read(entry);
    let asset: ResolvedAsset | undefined;
    if (cached) {
      const manifestPath = [...cached.keys()].find(
        (path) => !path.includes("/") && isManifest(path),
      );
      asset = await loadAsset(new MemoryTree(cached), manifestPath ?? "", {
        ...{ source, label: ref },
        ...(git ? { git } : {}),
        ...(npm ? { npm } : {}),
      });
    } else if (git) asset = await this.#git.locked(git, { fetch });
    else if (npm && fetch) asset = await this.#npm.locked(npm);
    if (asset && !matchesLock(asset, entry)) throw changedContent(entry);
    return asset;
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
        ? `built-in asset ${name} ${version} is newer than this version of lamctl`
        : `built-in asset ${name} ${version} was never released`,
      { hint: newer ? "upgrade lamctl" : `available: ${newest.join(", ")}` },
    );
  }
}

const isManifest = (path: string): boolean => path.endsWith(".lam.yaml");

function changedContent({ manifest, source }: Pick<LockEntry, "manifest" | "source">): LamError {
  return new LamError(
    "LAM_E_LOCK_MISMATCH",
    `the content of ${source} asset ${manifest.name} ${manifest.version} differs from lam.lock`,
    {
      hint:
        source === "git" || source === "npm"
          ? "if you expect a change, review it with lamctl update"
          : "restore lam.lock from version control, or remove the entry to lock it again",
    },
  );
}

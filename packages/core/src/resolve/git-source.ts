import semver from "semver";
import { z } from "zod";
import { LamError } from "../errors/lam-error.js";
import type { NetworkGate } from "../net/gate.js";
import type { AssetRef, Selector } from "../refs/asset-ref.js";
import { YamlFile } from "../yaml/yaml-file.js";
import { type LockEntry, type ResolvedAsset, loadAsset } from "./asset.js";
import { SubTree } from "./file-tree.js";
import type { AssetSummary, GitClient, RegistryDescription, RegistrySource } from "./sources.js";

const MANIFEST = "asset.lam.yaml";
const REGISTRY_FILE = "registry.yaml";
const RegistryFile = z.object({
  name: z.string().optional(),
  description: z.string().optional(),
  maintainers: z.array(z.string()).optional(),
});

/** The folder and the name of the manifest a subpath points to. */
function locate(subpath: string | undefined): { folder: string; manifest: string } {
  if (subpath === undefined) return { folder: "", manifest: MANIFEST };
  if (!subpath.endsWith(".lam.yaml")) return { folder: subpath, manifest: MANIFEST };
  const slash = subpath.lastIndexOf("/");
  return { folder: slash < 0 ? "" : subpath.slice(0, slash), manifest: subpath.slice(slash + 1) };
}

export interface GitSourceOptions {
  git: GitClient;
  gate: NetworkGate;
  /** Called when an older copy is used because the repository cannot be reached. */
  onStale?: ((url: string) => void) | undefined;
}

/** Assets in Git repositories, read from the copies on this machine. */
export class GitAssets {
  readonly #options: GitSourceOptions;
  /** Repositories that are up to date, so that one command asks for each only once. */
  readonly #synced = new Map<string, Promise<void>>();

  constructor(options: GitSourceOptions) {
    this.#options = options;
  }

  sync(url: string): Promise<void> {
    const { git, gate } = this.#options;
    let done = this.#synced.get(url);
    if (!done) {
      const target = url.startsWith("file:") ? undefined : `git+${url}`;
      done = gate.request(`fetch ${url}`, (request) => git.sync(url, request), target);
      this.#synced.set(url, done);
    }
    return done;
  }

  /** Branches and tags: the latest ones, or those of the copy when there is no network. */
  async refs(url: string): Promise<ReadonlyMap<string, string>> {
    const { git, gate, onStale } = this.#options;
    const copy = gate.offline ? await git.refs(url) : undefined;
    if (copy) return copy;
    try {
      await this.sync(url);
    } catch (error) {
      const unreachable = error instanceof LamError && error.code === "LAM_E_OFFLINE_REQUIRED";
      const older = unreachable ? await git.refs(url) : undefined;
      if (!older) throw error;
      onStale?.(url);
      return older;
    }
    return (await git.refs(url)) ?? new Map();
  }

  /** What a copy has, without looking for anything newer. Fetches it when there is none. */
  async knownRefs(url: string): Promise<ReadonlyMap<string, string>> {
    return (await this.#options.git.refs(url)) ?? (await this.refs(url));
  }

  load(url: string, commit: string, subpath: string | undefined): Promise<ResolvedAsset> {
    const { folder, manifest } = locate(subpath);
    const tree = new SubTree(this.#options.git.tree(url, commit), folder);
    const shown = subpath === undefined ? url : `${url}#${subpath}`;
    return loadAsset(tree, manifest, {
      source: "git",
      git: { url, commit, ...(subpath === undefined ? {} : { subpath }) },
      label: `${shown} (${commit.slice(0, 10)})`,
    });
  }

  /** The commit behind a branch, tag or hash. */
  async commitOf(url: string, gitref: string | undefined): Promise<string> {
    const refs = await this.refs(url);
    const found =
      gitref === undefined
        ? refs.get("HEAD")
        : (refs.get(`refs/tags/${gitref}`) ??
          refs.get(`refs/heads/${gitref}`) ??
          (/^[0-9a-f]{7,64}$/.test(gitref)
            ? await this.#options.git.commit(url, gitref)
            : undefined));
    if (found !== undefined) return found;
    throw new LamError(
      "LAM_E_ASSET_NOT_FOUND",
      gitref === undefined
        ? `the repository ${url} is empty`
        : `${url} has no branch, tag or commit ${gitref}`,
    );
  }

  /** Resolve `git+<url>#<path>@<ref>`. */
  async resolve({ url, subpath, gitref }: Extract<AssetRef, { kind: "git" }>) {
    const commit = await this.commitOf(url, gitref);
    const { folder, manifest } = locate(subpath);
    const tree = new SubTree(this.#options.git.tree(url, commit), folder);
    if ((await tree.kind(manifest)) !== "file") {
      const path = folder === "" ? manifest : `${folder}/${manifest}`;
      throw new LamError("LAM_E_ASSET_NOT_FOUND", `${url} has no file ${path}`, {
        hint: "name the folder of the asset after #, as in git+<url>#assets/<name>@<tag>",
      });
    }
    return this.load(url, commit, subpath);
  }

  /**
   * Exactly the commit of a lock entry, or undefined when it would have to be downloaded. A commit
   * that no branch or tag leads to any more was replaced by its author.
   */
  async locked(
    git: NonNullable<LockEntry["git"]>,
    { fetch }: { fetch: boolean },
  ): Promise<ResolvedAsset | undefined> {
    const { url, commit, subpath } = git;
    if (!(await this.#options.git.commit(url, commit))) {
      if (!fetch) return undefined;
      await this.sync(url);
      if (!(await this.#options.git.commit(url, commit))) {
        throw new LamError(
          "LAM_E_LOCK_MISMATCH",
          `${url} does not have the locked commit ${commit.slice(0, 10)} any more`,
          {
            hint: "its history was rewritten; if that was intended, review the change with lamctl update",
          },
        );
      }
    }
    return this.load(url, commit, subpath);
  }
}

/** A repository with one folder per asset in `assets/`, and a tag `<name>@<version>` per release. */
export class GitRegistry implements RegistrySource {
  constructor(
    readonly name: string,
    readonly locator: string,
    private readonly repository: { url: string; gitref?: string },
    private readonly assets: GitAssets,
    private readonly git: GitClient,
  ) {}

  sync(): Promise<void> {
    return this.assets.sync(this.repository.url);
  }

  async fetch(name: string, selector: Selector | undefined): Promise<ResolvedAsset | undefined> {
    const refs = await this.assets.refs(this.repository.url);
    return this.#newest(refs, name, selector);
  }

  async about(): Promise<RegistryDescription> {
    const { url } = this.repository;
    const main = this.#main((await this.git.refs(url)) ?? new Map());
    if (main === undefined) return {};
    const tree = this.git.tree(url, main);
    if ((await tree.kind(REGISTRY_FILE)) !== "file") return {};
    const text = Buffer.from(await tree.read(REGISTRY_FILE)).toString("utf8");
    const { data } = RegistryFile.safeParse(new YamlFile(REGISTRY_FILE, text).toData());
    return {
      ...(data?.name === undefined ? {} : { title: data.name }),
      ...(data?.description === undefined ? {} : { description: data.description }),
      ...(data?.maintainers === undefined ? {} : { maintainers: data.maintainers }),
    };
  }

  async list(): Promise<AssetSummary[]> {
    const refs = await this.assets.knownRefs(this.repository.url);
    const main = this.#main(refs);
    const tree = main === undefined ? undefined : this.git.tree(this.repository.url, main);
    const folders = (await tree?.kind("assets")) === "directory" ? await tree!.list("assets") : [];
    const names = new Set([
      ...folders,
      ...[...refs.keys()].flatMap((ref) => /^refs\/tags\/(.+)@[^@]+$/.exec(ref)?.[1] ?? []),
    ]);
    const assets = await Promise.all(
      [...names].sort().map((name) => this.#newest(refs, name, undefined)),
    );
    return assets.flatMap((asset) => (asset ? [summaryOf(asset, this.name)] : []));
  }

  /** The branch assets without tags come from. */
  #main(refs: ReadonlyMap<string, string>): string | undefined {
    const { gitref } = this.repository;
    if (gitref === undefined) return refs.get("HEAD");
    return refs.get(`refs/heads/${gitref}`) ?? refs.get(`refs/tags/${gitref}`);
  }

  async #newest(
    refs: ReadonlyMap<string, string>,
    name: string,
    selector: Selector | undefined,
  ): Promise<ResolvedAsset | undefined> {
    const { url } = this.repository;
    const subpath = `assets/${name}`;
    const prefix = `refs/tags/${name}@`;
    const tagged = new Map(
      [...refs].flatMap(([ref, commit]) => {
        const version = ref.startsWith(prefix) ? ref.slice(prefix.length) : "";
        return semver.valid(version) === version && version !== "" ? [[version, commit]] : [];
      }),
    );
    if (tagged.size > 0) {
      const version = chooseVersion(`${this.name}/${name}`, [...tagged.keys()], selector);
      const asset = checkName(await this.load(tagged.get(version)!, subpath), name);
      const actual = asset.manifest.metadata.version;
      if (actual === version) return asset;
      throw new LamError(
        "LAM_E_SCHEMA_INVALID",
        `the tag ${name}@${version} of ${this.name} holds version ${actual} of the manifest`,
        { hint: "the maintainers of the registry have to correct the tag or metadata.version" },
      );
    }
    const main = this.#main(refs);
    if (main === undefined) return undefined;
    const manifest = `${subpath}/${MANIFEST}`;
    if ((await this.git.tree(url, main).kind(manifest)) !== "file") return undefined;
    const asset = checkName(await this.load(main, subpath), name);
    chooseVersion(`${this.name}/${name}`, [asset.manifest.metadata.version], selector);
    return asset;
  }

  private load(commit: string, subpath: string): Promise<ResolvedAsset> {
    return this.assets.load(this.repository.url, commit, subpath);
  }
}

export function checkName(asset: ResolvedAsset, name: string): ResolvedAsset {
  const actual = asset.manifest.metadata.name;
  if (actual === name) return asset;
  throw new LamError("LAM_E_SCHEMA_INVALID", `the asset ${name} calls itself ${actual}`, {
    hint: "metadata.name has to be the name of its folder or package",
  });
}

/** The newest version a selector allows. Throws when there are versions but none fits. */
export function chooseVersion(
  asset: string,
  versions: readonly string[],
  selector: Selector | undefined,
  latest?: string,
): string {
  const sorted = [...versions].sort(semver.rcompare);
  const stable = sorted.find((version) => semver.prerelease(version) === null);
  let found: string | undefined;
  if (selector === undefined || (selector.type === "tag" && selector.value === "latest")) {
    found = latest ?? stable ?? sorted[0];
  } else if (selector.type === "manifest") {
    found = sorted.find((version) => version === selector.value);
  } else if (selector.type === "range") {
    found = semver.maxSatisfying(sorted, selector.value) ?? undefined;
  }
  if (found !== undefined) return found;
  throw new LamError(
    "LAM_E_ASSET_NOT_FOUND",
    `no version of ${asset} matches ${selector?.value ?? "latest"}`,
    { hint: `available: ${sorted.slice(0, 5).join(", ")}${sorted.length > 5 ? ", …" : ""}` },
  );
}

export function summaryOf({ manifest }: ResolvedAsset, registry: string): AssetSummary {
  const { name, version, title, description, tags } = manifest.metadata;
  return {
    name,
    version,
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    tags,
    registry,
  };
}

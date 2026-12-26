import { createHash } from "node:crypto";
import { posix } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { LamError } from "../errors/lam-error.js";
import type { GatedRequest, NetworkGate } from "../net/gate.js";
import type { AssetRef, Selector } from "../refs/asset-ref.js";
import type { ReleaseIndex } from "../schema/machine-files.js";
import { relativePathProblem } from "../util/paths.js";
import { readTar } from "../util/tar.js";
import { type LockEntry, type ResolvedAsset, loadAsset } from "./asset.js";
import { type AssetFiles, MemoryTree, SubTree } from "./file-tree.js";
import { checkName, chooseVersion } from "./git-source.js";
import type { AssetSummary, NpmClient, RegistryDescription, RegistrySource } from "./sources.js";

const MAX_UNPACKED = 64 * 1024 * 1024;
const PREFIX = "lam-asset-";

type NpmLocator = NonNullable<LockEntry["npm"]>;

/** Files of a package archive in memory. The first folder, usually `package`, is left out. */
export async function unpackPackage(archive: Uint8Array, label: string): Promise<AssetFiles> {
  let content: Buffer;
  try {
    content = await promisify(gunzip)(archive, { maxOutputLength: MAX_UNPACKED });
  } catch (error) {
    throw new LamError("LAM_E_ARCHIVE_INVALID", `${label} is not a package of at most 64 MiB`, {
      cause: error,
    });
  }
  const files = new Map<string, Uint8Array>();
  await readTar({ name: label, content }, ({ name, type }) => {
    // npm leaves links out when it packs, so nothing refers to one.
    if (type !== "file") return undefined;
    const path = name.slice(name.indexOf("/") + 1);
    const problem = relativePathProblem(path);
    if (problem) throw new LamError("LAM_E_PATH_ESCAPE", `${label}: the path "${name}" ${problem}`);
    const chunks: Buffer[] = [];
    return {
      write: (chunk) => void chunks.push(Buffer.from(chunk)),
      end: () => void files.set(path, Buffer.concat(chunks)),
    };
  });
  return files;
}

const integrityOf = (archive: Uint8Array): string =>
  `sha512-${createHash("sha512").update(archive).digest("base64")}`;

/** Assets published as npm packages. */
export class NpmAssets {
  constructor(
    private readonly npm: NpmClient,
    private readonly gate: NetworkGate,
  ) {}

  /** Run a request for a package, knowing which server has to answer. */
  async request<Result>(
    what: string,
    name: string,
    run: (request: GatedRequest) => Promise<Result>,
  ): Promise<Result> {
    const registry = this.gate.offline ? undefined : await this.npm.registryOf(name);
    return this.gate.request(what, run, registry === undefined ? undefined : `npm+${registry}`);
  }

  /** The newest version of a package a range allows, or undefined without such a package. */
  async find(
    name: string,
    selector: Selector | undefined,
    label = name,
  ): Promise<ResolvedAsset | undefined> {
    const { npm } = this;
    const found = await this.request(`look up the package ${name}`, name, (request) =>
      npm.view(name, request),
    );
    if (!found) return undefined;
    const version = chooseVersion(label, found.versions, selector, found.latest);
    const archive = await this.#pack(name, version);
    return this.#load({ package: name, version, integrity: integrityOf(archive) }, archive);
  }

  async resolve({ package: name, range }: Extract<AssetRef, { kind: "npm" }>) {
    const selector = range === undefined ? undefined : ({ type: "range", value: range } as const);
    const asset = await this.find(name, selector);
    if (asset) return asset;
    throw new LamError("LAM_E_ASSET_NOT_FOUND", `there is no npm package ${name}`, {
      hint: "check its name, and that npm is signed in to your registry",
    });
  }

  /** Exactly the package of a lock entry, whose archive must not have changed. */
  async locked(locator: NpmLocator): Promise<ResolvedAsset> {
    const archive = await this.#pack(locator.package, locator.version);
    const algorithm = locator.integrity.slice(0, locator.integrity.indexOf("-"));
    const digest = createHash(algorithm).update(archive).digest("base64");
    if (locator.integrity !== `${algorithm}-${digest}`) {
      throw new LamError(
        "LAM_E_LOCK_MISMATCH",
        `the package ${locator.package}@${locator.version} is not the one in lam.lock`,
        {
          hint: "somebody replaced it; if that was intended, review the change with lamctl update",
        },
      );
    }
    return this.#load(locator, archive);
  }

  /**
   * Files of an earlier built-in asset, from the release that contained it. Whoever calls this
   * compares them with the release index.
   */
  async release(
    name: string,
    { files, package: { name: source, version } }: ReleaseIndex["assets"][string][string],
  ): Promise<AssetFiles> {
    const content = await unpackPackage(
      await this.#pack(source, version),
      `the package ${source}@${version}`,
    );
    return new Map(
      files.flatMap(({ path }) => {
        const file = content.get(`dist/assets/${name}/${path}`);
        return file ? [[path, file]] : [];
      }),
    );
  }

  #pack(name: string, version: string): Promise<Uint8Array> {
    const { npm } = this;
    return this.request(`download the package ${name}@${version}`, name, (request) =>
      npm.pack(name, version, request),
    );
  }

  async #load(npm: NpmLocator, archive: Uint8Array): Promise<ResolvedAsset> {
    const label = `the package ${npm.package}@${npm.version}`;
    const files = await unpackPackage(archive, label);
    const path = manifestPath(files, label);
    const folder = posix.dirname(path);
    const tree = new SubTree(new MemoryTree(files), folder === "." ? "" : folder);
    return loadAsset(tree, posix.basename(path), { source: "npm", npm, label });
  }
}

/** Where `lam.manifest` in package.json says the manifest is. */
function manifestPath(files: AssetFiles, label: string): string {
  let data: { lam?: { manifest?: unknown } } | undefined;
  try {
    data = JSON.parse(Buffer.from(files.get("package.json")!).toString("utf8")) as typeof data;
  } catch {
    data = undefined;
  }
  const path = data?.lam?.manifest;
  const isPath = typeof path === "string" && path.endsWith(".lam.yaml");
  const normal = isPath ? posix.normalize(path) : "";
  if (isPath && relativePathProblem(normal) === undefined && files.has(normal)) return normal;
  throw new LamError("LAM_E_SCHEMA_INVALID", `${label} is not an asset for lamctl`, {
    hint: 'its package.json needs "lam": { "manifest": "asset.lam.yaml" }, naming a file it contains',
  });
}

/** The packages `<scope>/lam-asset-<name>` of an npm scope. */
export class NpmRegistry implements RegistrySource {
  constructor(
    readonly name: string,
    readonly locator: string,
    private readonly scope: string,
    private readonly assets: NpmAssets,
    private readonly npm: NpmClient,
  ) {}

  async fetch(name: string, selector: Selector | undefined): Promise<ResolvedAsset | undefined> {
    const label = `${this.name}/${name}`;
    const asset = await this.assets.find(`${this.scope}/${PREFIX}${name}`, selector, label);
    return asset && checkName(asset, name);
  }

  about(): Promise<RegistryDescription> {
    return Promise.resolve({});
  }

  async list(): Promise<AssetSummary[]> {
    const { npm, scope } = this;
    const prefix = `${scope}/${PREFIX}`;
    const found = await this.assets.request(`search ${scope}`, prefix, (request) =>
      npm.search(scope, PREFIX, request),
    );
    return found
      .filter(({ name }) => name.startsWith(prefix))
      .map(({ name, version, description }) => ({
        name: name.slice(prefix.length),
        version,
        ...(description === undefined ? {} : { description }),
        tags: [],
        registry: this.name,
      }));
  }

  /** npm keeps no copy: every package is locked and cached when it is installed. */
  sync(): Promise<void> {
    return Promise.resolve();
  }
}

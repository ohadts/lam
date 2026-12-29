import { Document } from "yaml";
import type { LamErrorCode } from "../errors/codes.js";
import { LamError } from "../errors/lam-error.js";
import { type Issue, hasErrors, issuesToError } from "../issues.js";
import { parseMachineFile } from "../load.js";
import type { NetworkGate } from "../net/gate.js";
import { checkProjectAssets } from "../project/check.js";
import { parseAssetRef } from "../refs/asset-ref.js";
import { parseRegistryLocator } from "../refs/registry.js";
import { type LockFile, LockFileSchema } from "../schema/machine-files.js";
import type { InstanceSpec, ProjectFile } from "../schema/project-file.js";
import { canonicalJson, digestData } from "../util/digest.js";
import { readTextIfExists } from "../util/files.js";
import type { YamlFile } from "../yaml/yaml-file.js";
import { type LockEntry, type ResolvedAsset, matchesLock } from "./asset.js";
import {
  applyVersionShortcut,
  imageReferences,
  instanceParameters,
  registryInput,
} from "./instance.js";
import { type Requirements, resolveRequirements } from "./requirements.js";
import { type ApiDescription, type LockedSpec, isUrl } from "./api-descriptions.js";
import type { ManifestCache } from "./manifest-cache.js";
import type { Resolver } from "./resolver.js";
import type { ImageMetadataSource } from "./sources.js";
import { variantFor } from "./platform.js";

const DEFAULT_PLATFORMS = ["linux/amd64", "linux/arm64"];

/** An instance with everything the planner needs to know about its asset. */
export interface ResolvedInstance {
  asset: ResolvedAsset;
  /** The entry of lam.yaml, with the version shortcut applied. */
  spec: InstanceSpec;
  params: Record<string, unknown>;
  images: LockEntry["images"];
  /** Instance behind each requirement, by alias. */
  providers: Readonly<Record<string, string>>;
  /** Owner, for a private instance lamctl added (specs/04 §4). */
  managedBy?: string;
  /** API descriptions by parameter, or why one in the project cannot be used. */
  descriptions?: ReadonlyMap<string, ApiDescription | LamError>;
}

export type ResolvedInstances = ReadonlyMap<string, ResolvedInstance>;

export interface LockInput {
  /** lam.yaml, for locating problems. */
  doc: YamlFile;
  project: ProjectFile;
  previous: LockFile | undefined;
  resolver: Resolver;
  images: ImageMetadataSource;
  gate: NetworkGate;
  /** Platform containers run on, such as linux/amd64. */
  platform: string;
  /**
   * Instances that move to what their references give now, with what lamctl added for them: newer
   * assets, images and API descriptions.
   */
  refresh?: ReadonlySet<string>;
}

export interface LockResult {
  lock: LockFile;
  /** lam.yaml with the private instances. Use it wherever instances are selected or planned. */
  project: ProjectFile;
  instances: ResolvedInstances;
  /** Changes the user did not ask for, such as an edited local manifest. */
  notices: string[];
}

export async function loadLockFile(path: string): Promise<LockFile | undefined> {
  const text = await readTextIfExists(path);
  if (text === undefined) return undefined;
  const { model, issues } = parseMachineFile("lock", text, path);
  if (!model) throw issuesToError(issues, path);
  return model;
}

/** lam.lock as text. Equal content always gives equal bytes. */
export function renderLock(lock: LockFile): string {
  const sorted = JSON.parse(canonicalJson(LockFileSchema.parse(lock))) as LockFile;
  for (const entry of Object.values(sorted.assets)) {
    entry.files.sort((a, b) => (a.path < b.path ? -1 : 1));
  }
  const document = new Document({ lockVersion: sorted.lockVersion, assets: sorted.assets });
  document.commentBefore = " Written by lamctl. Commit this file, but do not edit it.";
  return document.toString({ lineWidth: 0 });
}

/**
 * Bring the lock in line with lam.yaml. Entries that still match are kept exactly as they are,
 * including image pins whose tag has moved since (specs/03 §2).
 */
export async function lockProject(input: LockInput): Promise<LockResult> {
  const { previous, resolver, gate, images, platform } = input;
  const notices: string[] = [];
  const isRefreshed = (name: string): boolean => {
    for (let own: string | undefined = name; own !== undefined;) {
      if (input.refresh?.has(own)) return true;
      own = previous?.assets[own]?.managedBy;
    }
    return false;
  };
  const load = async (name: string, use: string): Promise<ResolvedAsset> => {
    const entry = previous?.assets[name];
    // A built-in keeps its locked manifest even if its software version changes: only an
    // explicit update moves it.
    const same = entry && (entry.ref === use || sameBuiltin(entry, use));
    const keep = same && !isRefreshed(name) && isFromRegistry(entry, input.project, use);
    const asset = keep ? await resolver.locked(entry, { fetch: true }) : undefined;
    if (asset && entry?.source === "file" && !matchesLock(asset, entry)) {
      notices.push(`${name}: ${use} has changed, lam.lock is updated`);
    }
    return asset ?? (await resolver.resolve(use));
  };
  const assets = new Map<string, ResolvedAsset>();
  for (const [name, { use }] of Object.entries(input.project.assets)) {
    assets.set(name, await load(name, use));
  }
  const requirements = await resolveRequirements(input.project, assets, load);
  const { project, managedBy } = requirements;
  const instances = resolveInstances(input.doc, requirements, assets);
  const pins = new Map<string, LockEntry["images"][string]>();
  for (const entry of Object.values(previous?.assets ?? {})) {
    for (const image of Object.values(entry.images)) pins.set(image.ref, image);
  }
  const specPins = Object.values(previous?.assets ?? {}).flatMap(({ specs = [] }) => specs);
  const lock: LockFile = { lockVersion: 1, assets: {} };
  /** Images looked up by this run. */
  const current = new Set<string>();
  const resolved = new Map<string, ResolvedInstance>();
  for (const [name, instance] of instances) {
    const { asset, params } = instance;
    const own = previous?.assets[name]?.images ?? {};
    const pinned: LockEntry["images"] = {};
    const platforms = asset.manifest.spec.platforms ?? DEFAULT_PLATFORMS;
    for (const [service, ref] of Object.entries(imageReferences(asset.manifest, params))) {
      const existing = own[service]?.ref === ref ? own[service] : pins.get(ref);
      let image = existing;
      const renew = isRefreshed(name) && !current.has(ref);
      if (renew || !image || !variantFor(image.digests, platform)) {
        const found = await gate.request(
          `look up the image ${ref}`,
          ({ signal }) => images.resolve(ref, signal),
          ref,
        );
        const digests = Object.fromEntries(
          platforms.flatMap((item) => (found[item] === undefined ? [] : [[item, found[item]]])),
        );
        // Keep what was locked before and only add platforms.
        image = { ref, digests: renew ? digests : { ...digests, ...existing?.digests } };
        current.add(ref);
      }
      requirePlatform(image, platform, name);
      pins.set(ref, image);
      pinned[service] = image;
    }
    const refresh = isRefreshed(name);
    const ownSpecs = previous?.assets[name]?.specs ?? [];
    const known = [...ownSpecs, ...specPins];
    const descriptions = await loadDescriptions(instance, resolver, { known, refresh });
    const entry = lockEntry(project, name, asset, params, pinned, managedBy.get(name));
    const specs = lockedSpecs(descriptions, ownSpecs);
    lock.assets[name] = { ...entry, ...(specs.length > 0 ? { specs } : {}) };
    resolved.set(name, { ...instance, images: pinned, descriptions });
  }
  return { lock: LockFileSchema.parse(lock), project, instances: resolved, notices };
}

/**
 * Check that the lock covers lam.yaml exactly, without changing anything. Problems that can be
 * found locally are reported before anything is downloaded.
 */
export async function verifyLock(input: Omit<LockInput, "images" | "gate">): Promise<LockResult> {
  const { previous, resolver, platform } = input;
  const fail = (problems: string[]): never => {
    throw new LamError(
      "LAM_E_LOCK_MISMATCH",
      ["lam.lock does not match the project", ...problems.map((text) => `  ${text}`)].join("\n"),
      { hint: "run lamctl install without --frozen-lockfile and commit lam.lock" },
    );
  };
  if (!previous) return fail(["lam.lock is missing"]);

  const problems: string[] = [];
  for (const [name, { managedBy }] of Object.entries(previous.assets)) {
    if (managedBy !== undefined || Object.hasOwn(input.project.assets, name)) continue;
    problems.push(`${name}: is not in lam.yaml`);
  }
  const loaded = new Map<string, ResolvedAsset>();
  for (const fetch of [false, true]) {
    const load = async (name: string, use: string): Promise<ResolvedAsset | undefined> => {
      const entry = previous.assets[name];
      const known = loaded.get(name);
      if (known) return known;
      if (!entry) problems.push(`${name}: is not locked`);
      else if (entry.ref !== use) problems.push(`${name}: is locked as ${entry.ref}, not ${use}`);
      else {
        const asset = await resolver.locked(entry, { fetch });
        if (!asset) return undefined;
        if (!matchesLock(asset, entry)) problems.push(`${name}: ${use} has changed`);
        loaded.set(name, asset);
        return asset;
      }
      return undefined;
    };
    const assets = new Map<string, ResolvedAsset>();
    for (const [name, { use }] of Object.entries(input.project.assets)) {
      const asset = await load(name, use);
      if (asset) assets.set(name, asset);
    }
    if (problems.length > 0) return fail(problems);
    // A provider that is not loaded yet looks as if it were missing.
    const complete = assets.size === Object.keys(input.project.assets).length;
    const requirements = complete
      ? await resolveRequirements(input.project, assets, load)
      : {
          project: input.project,
          providers: new Map<string, Record<string, string>>(),
          managedBy: new Map<string, string>(),
          issues: [],
        };
    if (problems.length > 0) return fail(problems);
    const { project, managedBy } = requirements;
    const instances = resolveInstances(input.doc, requirements, assets);
    if (complete) {
      for (const [name, entry] of Object.entries(previous.assets)) {
        if (entry.managedBy === managedBy.get(name)) continue;
        problems.push(`${name}: is locked for ${entry.managedBy ?? "lam.yaml"}, which changed`);
      }
    }
    for (const [name, { asset, params }] of instances) {
      const entry = previous.assets[name]!;
      const { inputDigest } = lockEntry(
        project,
        name,
        asset,
        params,
        entry.images,
        managedBy.get(name),
      );
      if (inputDigest !== entry.inputDigest) {
        problems.push(`${name}: its settings changed what must be locked`);
        continue;
      }
      const references = imageReferences(asset.manifest, params);
      const expected = Object.entries(references).map(([service, ref]) => `${service}=${ref}`);
      const actual = Object.entries(entry.images).map(([service, { ref }]) => `${service}=${ref}`);
      if (expected.sort().join() !== actual.sort().join()) {
        problems.push(`${name}: its images are not locked completely`);
      } else if (
        Object.values(entry.images).some(({ digests }) => !variantFor(digests, platform))
      ) {
        problems.push(`${name}: has no image locked for ${platform}`);
      }
    }
    if (problems.length > 0) return fail(problems);
    if (assets.size === Object.keys(project.assets).length) {
      const all = new Map<string, ResolvedInstance>();
      for (const [name, instance] of instances) {
        const { images, specs = [] } = previous.assets[name]!;
        const options = { known: specs, refresh: false, frozen: true };
        const descriptions = await loadDescriptions(instance, resolver, options);
        if (digestData(lockedSpecs(descriptions, specs)) !== digestData(sortedSpecs(specs))) {
          problems.push(`${name}: its API descriptions are not locked completely`);
        }
        all.set(name, { ...instance, images, descriptions });
      }
      if (problems.length > 0) return fail(problems);
      return { lock: previous, project, instances: all, notices: [] };
    }
  }
  return fail(["some assets could not be loaded"]);
}

const PROJECT_MISTAKES: readonly LamErrorCode[] = [
  "LAM_E_FILE_UNREADABLE",
  "LAM_E_SCHEMA_INVALID",
  "LAM_E_PATH_ESCAPE",
];

/** Read the API descriptions an instance refers to, downloading those that are not cached. */
async function loadDescriptions(
  { asset, params }: Pick<ResolvedInstance, "asset" | "params">,
  { descriptions }: Resolver,
  options: { known: readonly LockedSpec[]; refresh: boolean; frozen?: boolean },
): Promise<Map<string, ApiDescription | LamError>> {
  const found = new Map<string, ApiDescription | LamError>();
  const files = Object.values(asset.manifest.spec.services).flatMap((service) => service.files);
  for (const { openapi } of files) {
    const source = openapi && params[openapi.document];
    if (!openapi || typeof source !== "string") continue;
    try {
      found.set(openapi.document, await descriptions.load(source, options));
    } catch (error) {
      // A mistake in a file of the project only matters to whoever starts the instance.
      if (!(error instanceof LamError) || isUrl(source)) throw error;
      if (!PROJECT_MISTAKES.includes(error.code)) throw error;
      found.set(openapi.document, error);
    }
  }
  return found;
}

/** What to lock. Entries of a description that cannot be read now stay as they are. */
function lockedSpecs(
  descriptions: ReadonlyMap<string, ApiDescription | LamError>,
  previous: readonly LockedSpec[],
): LockedSpec[] {
  const found = new Map<string, LockedSpec>();
  for (const description of descriptions.values()) {
    const specs = description instanceof LamError ? previous : description.specs;
    for (const spec of specs) found.set(spec.url, spec);
  }
  return sortedSpecs([...found.values()]);
}

/** Store the files of every locked asset, so the project also starts after a CLI upgrade. */
export async function cacheAssets(
  cache: ManifestCache,
  instances: ResolvedInstances,
): Promise<void> {
  for (const { asset } of instances.values()) {
    if (asset.source !== "file") await cache.write(asset);
  }
}

/** Validate instances against their manifests and fill in parameters. Reports every problem. */
function resolveInstances(
  doc: YamlFile,
  { project, providers, managedBy, issues: unmet }: Requirements,
  assets: ReadonlyMap<string, ResolvedAsset>,
): Map<string, Omit<ResolvedInstance, "images">> {
  const issues: Issue[] = [...unmet];
  const specs: Record<string, InstanceSpec> = {};
  for (const [name, spec] of Object.entries(project.assets)) {
    const asset = assets.get(name);
    if (!asset) continue;
    const { source, manifest } = asset;
    const applied = applyVersionShortcut(name, spec, manifest, source === "builtin");
    issues.push(...applied.issues);
    specs[name] = applied.instance;
  }
  const manifests = new Map([...assets].map(([name, { manifest }]) => [name, manifest]));
  issues.push(...checkProjectAssets({ ...project, assets: specs }, manifests));
  if (hasErrors(issues)) {
    throw issuesToError(
      issues.map((issue) => doc.locate(issue)),
      doc.path,
    );
  }
  return new Map(
    Object.entries(specs).map(([name, spec]) => {
      const asset = assets.get(name)!;
      const owner = managedBy.get(name);
      return [
        name,
        {
          asset,
          spec,
          params: instanceParameters(spec, asset.manifest),
          providers: providers.get(name) ?? {},
          ...(owner === undefined ? {} : { managedBy: owner }),
        },
      ];
    }),
  );
}

const sortedSpecs = (specs: readonly LockedSpec[]): LockedSpec[] =>
  [...specs].sort((a, b) => (a.url < b.url ? -1 : 1));

function lockEntry(
  project: ProjectFile,
  name: string,
  asset: ResolvedAsset,
  params: Record<string, unknown>,
  images: LockEntry["images"],
  managedBy: string | undefined,
): LockEntry {
  const { use } = project.assets[name]!;
  const { metadata, spec } = asset.manifest;
  const { source, git, npm } = asset;
  return {
    ref: use,
    source,
    ...(managedBy === undefined ? {} : { managedBy }),
    ...(git ? { git } : {}),
    ...(npm ? { npm } : {}),
    // Only what decides which artifacts are locked. Other parameters may change freely.
    inputDigest: digestData({
      ref: use,
      registry: registryInput(project, use),
      images: imageReferences(asset.manifest, params),
      requires: spec.requires,
    }),
    files: asset.fileDigests,
    manifest: { name: metadata.name, version: metadata.version, digest: asset.manifestDigest },
    images,
  };
}

/** Whether a locked asset is from the place that its registry has in lam.yaml now. */
function isFromRegistry({ git, npm }: LockEntry, project: ProjectFile, use: string): boolean {
  const locator = registryInput(project, use);
  if (locator === undefined) return true;
  const place = parseRegistryLocator(locator);
  if (place.type === "git") return git?.url === place.url;
  return npm?.package.startsWith(`${place.scope}/`) ?? false;
}

/** Whether a changed reference still names the locked built-in, as in postgres@16 → @17. */
function sameBuiltin(entry: LockEntry, use: string): boolean {
  if (entry.source !== "builtin") return false;
  const ref = parseAssetRef(use);
  if (ref.kind !== "named" || ref.registry !== undefined) return false;
  const pin = ref.selector?.type === "manifest" ? ref.selector.value : undefined;
  return ref.name === entry.manifest.name && (pin === undefined || pin === entry.manifest.version);
}

function requirePlatform(image: LockEntry["images"][string], platform: string, name: string): void {
  if (variantFor(image.digests, platform)) return;
  const available = Object.keys(image.digests);
  throw new LamError(
    "LAM_E_PLATFORM_UNSUPPORTED",
    `${name}: the image ${image.ref} is not available for ${platform}`,
    available.length > 0 ? { hint: `it supports ${available.join(", ")}` } : {},
  );
}

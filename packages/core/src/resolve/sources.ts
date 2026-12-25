import type { Selector } from "../refs/asset-ref.js";
import type { ReleaseIndex } from "../schema/machine-files.js";
import type { LockEntry, RemoteLocator } from "./asset.js";
import type { AssetFiles } from "./file-tree.js";

/** What `lam search` shows about an asset. */
export interface AssetSummary {
  name: string;
  version: string;
  title?: string;
  description?: string;
  tags: string[];
  /** `builtin` or the name of the registry. */
  registry: string;
}

/** An asset fetched from a registry or repository. */
export interface RemoteAsset extends RemoteLocator {
  source: "git" | "npm";
  manifestPath: string;
  files: AssetFiles;
}

/**
 * A place that offers assets by name (ADR-012). Implementations for Git and npm arrive in stage
 * 10. The resolver wraps every call in the NetworkGate, so implementations just do the work.
 */
export interface RegistrySource {
  /** Name under `registries:`. */
  readonly name: string;
  /** Where the registry lives. Two names for one place are not an ambiguity. */
  readonly locator: string;
  search(query: string): Promise<AssetSummary[]>;
  /** Newest version the selector allows, or undefined when the registry has no such asset. */
  fetch(name: string, selector: Selector | undefined): Promise<RemoteAsset | undefined>;
  /** Exactly the asset a lock entry describes. */
  fetchLocked(entry: LockEntry): Promise<RemoteAsset | undefined>;
}

/** Digests by platform for an image reference, as the image registry reports them now. */
export interface ImageMetadataSource {
  /** Only call this through the NetworkGate, as everything that takes a signal. */
  resolve(ref: string, signal?: AbortSignal): Promise<Readonly<Record<string, string>>>;
}

/** Downloads the files of an earlier release of a built-in, named by the release index. */
export interface ReleaseSource {
  fetch(
    name: string,
    version: string,
    release: ReleaseIndex["assets"][string][string],
  ): Promise<AssetFiles>;
}

import type { GatedRequest } from "../net/gate.js";
import type { Selector } from "../refs/asset-ref.js";
import type { ResolvedAsset } from "./asset.js";
import type { FileTree } from "./file-tree.js";

/** What `lamctl search` shows about an asset. */
export interface AssetSummary {
  name: string;
  version: string;
  title?: string;
  description?: string;
  tags: string[];
  /** `builtin` or the name of the registry. */
  registry: string;
}

/** The optional `registry.yaml` of a Git registry. For people only: nothing depends on it. */
export interface RegistryDescription {
  title?: string;
  description?: string;
  maintainers?: string[];
}

/**
 * A place that offers assets by name (ADR-012). Implementations send their requests through the
 * NetworkGate themselves, because a copy on this machine needs none.
 */
export interface RegistrySource {
  /** Name under `registries:`. */
  readonly name: string;
  /** Where the registry lives. Two names for one place are not an ambiguity. */
  readonly locator: string;
  /** What its registry.yaml says, as far as that is known on this machine. */
  about(): Promise<RegistryDescription>;
  /** Everything the registry offers, in its newest version. */
  list(): Promise<AssetSummary[]>;
  /** Newest version the selector allows, or undefined when the registry has no such asset. */
  fetch(name: string, selector: Selector | undefined): Promise<ResolvedAsset | undefined>;
  /** Get the latest state. */
  sync(): Promise<void>;
}

/** The part of the `git` program lamctl uses. Copies of repositories live in `~/.lam/registries`. */
export interface GitClient {
  /** Get the current branches and tags of a repository. Only call this through the NetworkGate. */
  sync(url: string, request: GatedRequest): Promise<void>;
  /** Commits by full name of the ref, plus `HEAD`. Undefined when there is no copy yet. */
  refs(url: string): Promise<ReadonlyMap<string, string> | undefined>;
  /** The full hash of a commit that the copy has. */
  commit(url: string, hash: string): Promise<string | undefined>;
  /** Files of a commit in the copy. */
  tree(url: string, commit: string): FileTree;
}

export interface NpmVersions {
  versions: string[];
  /** The version with the tag `latest`. */
  latest?: string;
}

/** The part of the `npm` program lamctl uses, with the user's own configuration. */
export interface NpmClient {
  /** The registry that serves a package, for telling a missing network from other problems. */
  registryOf(name: string): Promise<string | undefined>;
  /** Undefined when there is no such package. Only call this through the NetworkGate. */
  view(name: string, request: GatedRequest): Promise<NpmVersions | undefined>;
  /** The archive of a published version. Runs no scripts. Only through the NetworkGate. */
  pack(name: string, version: string, request: GatedRequest): Promise<Uint8Array>;
  /** Packages of a scope whose name contains a text. Only through the NetworkGate. */
  search(
    scope: string,
    text: string,
    request: GatedRequest,
  ): Promise<{ name: string; version: string; description?: string }[]>;
}

/** Digests by platform for an image reference, as the image registry reports them now. */
export interface ImageMetadataSource {
  /** Only call this through the NetworkGate, as everything that takes a signal. */
  resolve(ref: string, signal?: AbortSignal): Promise<Readonly<Record<string, string>>>;
}

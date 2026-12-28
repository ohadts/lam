import { posix } from "node:path";
import { LamError } from "../errors/lam-error.js";
import { type LocatedIssue, issuesToError } from "../issues.js";
import { parseAssetManifest } from "../load.js";
import type { AssetManifest } from "../schema/asset-manifest.js";
import type { AssetSource, LockFile } from "../schema/machine-files.js";
import { digestBytes, digestData } from "../util/digest.js";
import type { AssetFiles, FileTree } from "./file-tree.js";

export type LockEntry = LockFile["assets"][string];

/** Immutable origin of a downloaded asset, as recorded in lam.lock. */
export type RemoteLocator = Pick<LockEntry, "git" | "npm">;

/** A manifest with every file it refers to, and their digests. */
export interface ResolvedAsset extends RemoteLocator {
  source: AssetSource;
  manifest: AssetManifest;
  /** Digest of the manifest's data: changes in comments or layout do not affect it. */
  manifestDigest: string;
  manifestPath: string;
  files: AssetFiles;
  /** Path and digest of every file, sorted by path. */
  fileDigests: { path: string; digest: string }[];
  warnings: LocatedIssue[];
}

/**
 * Load a manifest and collect the files it refers to. Everything else in its folder is ignored.
 * `label` names the manifest in error messages.
 */
export async function loadAsset(
  tree: FileTree,
  manifestPath: string,
  origin: RemoteLocator & { source: AssetSource; label: string },
): Promise<ResolvedAsset> {
  const { label, ...locator } = origin;
  const content = await tree.read(manifestPath);
  const { model, doc, issues } = parseAssetManifest(Buffer.from(content).toString("utf8"), label);
  if (!model) throw issuesToError(issues, label);

  const files = new Map([[manifestPath, content]]);
  const add = async (path: string): Promise<void> => {
    // Links that point back up inside the folder would otherwise never end.
    if (path.split("/").length > 40) {
      throw new LamError("LAM_E_FILE_UNREADABLE", `${label}: folders are nested too deeply`);
    }
    const kind = await tree.kind(path);
    if (kind === "directory") {
      for (const name of await tree.list(path)) await add(posix.join(path, name));
    } else if (kind === "file") files.set(path, await tree.read(path));
    else {
      throw new LamError("LAM_E_FILE_UNREADABLE", `${label} refers to ${path}, which is missing`, {
        hint: "paths in a manifest are relative to the manifest",
      });
    }
  };
  for (const path of referencedPaths(model)) await add(posix.normalize(path));

  return {
    ...locator,
    manifest: model,
    manifestDigest: digestData(doc.toData()),
    manifestPath,
    files,
    fileDigests: fileDigestsOf(files),
    warnings: issues,
  };
}

export function fileDigestsOf(files: AssetFiles): ResolvedAsset["fileDigests"] {
  return [...files]
    .map(([path, content]) => ({ path, digest: digestBytes(content) }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
}

function referencedPaths({ spec }: AssetManifest): string[] {
  const sources = Object.values(spec.services).flatMap((service) =>
    service.files.flatMap((file) => (file.source === undefined ? [] : [file.source])),
  );
  return spec.generator ? [...sources, spec.generator] : sources;
}

/** Whether an asset is byte for byte the one a lock entry describes. */
export function matchesLock(asset: ResolvedAsset, entry: LockEntry): boolean {
  return (
    asset.manifest.metadata.name === entry.manifest.name &&
    asset.manifest.metadata.version === entry.manifest.version &&
    asset.manifestDigest === entry.manifest.digest &&
    digestData(asset.fileDigests) === digestData(sortedFiles(entry.files))
  );
}

export function sortedFiles(files: LockEntry["files"]): LockEntry["files"] {
  return [...files].sort((a, b) => (a.path < b.path ? -1 : 1));
}

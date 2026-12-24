import { LamError } from "../errors/lam-error.js";
import { ASSET_API_VERSION } from "../schema/asset-manifest.js";

/** Every versioned file format: the field that holds its version, and the current value. */
export const FILE_KINDS = {
  project: { field: "lamVersion", current: 1, label: "lam.yaml" },
  asset: { field: "apiVersion", current: ASSET_API_VERSION, label: "asset manifest" },
  lock: { field: "lockVersion", current: 1, label: "lam.lock" },
  state: { field: "stateVersion", current: 1, label: "state file" },
  config: { field: "configVersion", current: 1, label: "global config" },
  projects: { field: "projectsVersion", current: 1, label: "projects registry" },
  "release-index": { field: "indexVersion", current: 1, label: "release index" },
} as const;

export type FileKind = keyof typeof FILE_KINDS;

/**
 * Bring data from an older format version to the current one. Version 1 is the first, so there
 * is nothing to convert yet. Add a step per version here when a format changes.
 */
export function migrate(fileKind: FileKind, fromVersion: string | number, data: unknown): unknown {
  const { current, field, label } = FILE_KINDS[fileKind];
  if (fromVersion === current) return data;
  throw new LamError(
    "LAM_E_VERSION_UNSUPPORTED",
    `${label}: ${field} ${fromVersion} is not supported, expected ${current}`,
  );
}

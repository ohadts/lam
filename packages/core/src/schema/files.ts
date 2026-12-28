import type { z } from "zod";
import type { FileKind } from "../migrate/migrate.js";
import { AssetManifestSchema } from "./asset-manifest.js";
import {
  GlobalConfigSchema,
  LockFileSchema,
  ProjectsRegistrySchema,
  ReleaseIndexSchema,
  StateFileSchema,
} from "./machine-files.js";
import { ProjectFileSchema } from "./project-file.js";

/** The schema of every file format. */
export const FILE_SCHEMAS = {
  project: ProjectFileSchema,
  asset: AssetManifestSchema,
  lock: LockFileSchema,
  state: StateFileSchema,
  config: GlobalConfigSchema,
  projects: ProjectsRegistrySchema,
  "release-index": ReleaseIndexSchema,
} as const satisfies Record<FileKind, z.ZodType>;

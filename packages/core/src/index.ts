/** npm scope of every LAM package. Kept in one place so a rename stays trivial (ADR-010). */
export const NPM_SCOPE = "@lam";

export { ERROR_CODES, EXIT, type ExitCode, type LamErrorCode } from "./errors/codes.js";
export { LamError, type LamErrorOptions } from "./errors/lam-error.js";
export { renderErrorDocs } from "./errors/render-docs.js";
export { type Issue, type LocatedIssue, formatIssue, hasErrors, issuesToError } from "./issues.js";

export {
  type LoadedFile,
  loadAssetManifest,
  loadProjectFile,
  parseAssetManifest,
  parseMachineFile,
  parseProjectFile,
} from "./load.js";
export { type FileKind, FILE_KINDS, migrate } from "./migrate/migrate.js";
export { YamlFile } from "./yaml/yaml-file.js";

export { checkManifest } from "./manifest/check.js";
export { checkProject, checkProjectAssets } from "./project/check.js";
export { type EditOperation, editProjectFile } from "./project/edit.js";

export { type AssetRef, type Selector, formatAssetRef, parseAssetRef } from "./refs/asset-ref.js";
export { type RegistryLocator, parseRegistryLocator } from "./refs/registry.js";

export {
  type Evaluated,
  type Scope,
  dataScope,
  evaluate,
  evaluateDeep,
} from "./interpolation/evaluate.js";
export { evaluateOutputs, outputsScope } from "./interpolation/outputs.js";
export { type PathSegment, parseTemplate } from "./interpolation/parser.js";
export { referencesIn } from "./interpolation/references.js";
export {
  type ParameterResult,
  isSecretParameter,
  parametersToZod,
  validateParameters,
} from "./params/parameters.js";

export {
  ASSET_API_VERSION,
  type Action,
  type AssetManifest,
  AssetManifestSchema,
  type AssetSpec,
  type ParameterDefinition,
  type Probe,
  type Readiness,
  type ServiceDefinition,
  normalizeOutput,
} from "./schema/asset-manifest.js";
export { type Settings, parseDuration } from "./schema/common.js";
export { FILE_SCHEMAS } from "./schema/files.js";
export { renderJsonSchemas } from "./schema/json-schema.js";
export {
  type AssetSource,
  type GlobalConfig,
  GlobalConfigSchema,
  type LockFile,
  LockFileSchema,
  type PendingOperation,
  type ProjectsRegistry,
  ProjectsRegistrySchema,
  type ReleaseIndex,
  ReleaseIndexSchema,
  type StateFile,
  StateFileSchema,
} from "./schema/machine-files.js";
export {
  ENV_FORMATS,
  type EnvFormat,
  type InstanceSpec,
  type InstanceSpecInput,
  type ProjectFile,
  ProjectFileSchema,
  RESERVED_INSTANCE_NAMES,
} from "./schema/project-file.js";

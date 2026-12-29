/** The published npm package, which is also the name of the command (ADR-184). */
export const NPM_PACKAGE = "lamctl";

/** Scope of the packages inside this repository, which are never published. */
export const NPM_SCOPE = "@lam";

/** Version of this package. A test keeps it equal to package.json. */
export const CORE_VERSION = "1.0.0";

export { ERROR_CODES, EXIT, type ExitCode, type LamErrorCode } from "./errors/codes.js";
export { LamError, type LamErrorOptions } from "./errors/lam-error.js";
export { renderErrorDocs } from "./errors/render-docs.js";
export {
  type Issue,
  type LocatedIssue,
  formatIssue,
  fromZodIssues,
  hasErrors,
  issuesToError,
} from "./issues.js";

export {
  type LoadedFile,
  loadAssetManifest,
  loadProjectFile,
  parseAssetManifest,
  parseMachineFile,
  parseProjectFile,
} from "./load.js";
export { type FileKind, FILE_KINDS, migrate } from "./migrate/migrate.js";
export { YamlFile, findSelfReference, selfReferenceText } from "./yaml/yaml-file.js";

export { secretOutputs } from "./manifest/defaults.js";
export { checkManifest } from "./manifest/check.js";
export { checkProject, checkProjectAssets } from "./project/check.js";
export { type EditOperation, editProjectFile, setValue as setYamlValue } from "./project/edit.js";

export { type AssetRef, type Selector, formatAssetRef, parseAssetRef } from "./refs/asset-ref.js";
export { type GatedRequest, NetworkGate } from "./net/gate.js";
export { type Reachable, canConnect } from "./net/reachability.js";
export {
  type EffectiveSettings,
  type Environment,
  lamHome,
  loadGlobalConfig,
  resolveSettings,
  setGlobalRegistry,
  updateGlobalConfig,
} from "./config/settings.js";
export {
  ACCEPT_VARIABLE,
  type RequiredLicense,
  licenseError,
  missingLicenses,
} from "./preflight/licenses.js";
export {
  describeShortage,
  expectedMemory,
  memoryBytes,
  memoryShortages,
} from "./preflight/memory.js";
export { type IdentifiedProject, identifyProject, loadProjectsRegistry } from "./state/identity.js";
export {
  type ProjectLockOptions,
  type ProjectLockState,
  inspectProjectLock,
  releaseHeldLocks,
  withProjectLock,
} from "./state/project-lock.js";
export {
  STATE_DIR,
  type StateInspection,
  StateStore,
  ensureStateDir,
} from "./state/state-store.js";
export {
  finishTemporary,
  isProcessRunning,
  removeUnfinished,
  temporaryPath,
  writeFileAtomic,
  removeAbandoned,
} from "./util/atomic.js";
export { type TarItem, type TarSource, readTar, writeTar } from "./util/tar.js";
export { canonicalJson, digestBytes, digestData } from "./util/digest.js";
export { isRecord } from "./util/data.js";
export { canonicalPath, pathKind, readTextIfExists } from "./util/files.js";
export { closest, suggestionHint } from "./util/suggest.js";

export { type LockEntry, type ResolvedAsset, loadAsset, matchesLock } from "./resolve/asset.js";
export { type AssetChanges, compareAssets } from "./resolve/compare.js";
export { type AssetFiles, DiskTree, type FileTree, MemoryTree } from "./resolve/file-tree.js";
export {
  type LockInput,
  type LockResult,
  type ResolvedInstance,
  type ResolvedInstances,
  cacheAssets,
  loadLockFile,
  lockProject,
  renderLock,
  verifyLock,
} from "./resolve/lock.js";
export { emulatedImages, variantFor } from "./resolve/platform.js";
export { applyVersionShortcut, imageReferences, instanceParameters } from "./resolve/instance.js";
export {
  type GeneratorContext,
  generatorIdentity,
  isApproved,
  runGenerator,
} from "./resolve/generator.js";
export { assertNotInUse, withProviders } from "./resolve/requirements.js";
export { ManifestCache } from "./resolve/manifest-cache.js";
export { Resolver, type ResolverOptions } from "./resolve/resolver.js";
export type {
  AssetSummary,
  ImageMetadataSource,
  GitClient,
  NpmClient,
  NpmVersions,
  RegistryDescription,
  RegistrySource,
} from "./resolve/sources.js";
export { type ApplyInput, type SeedOptions, applyPlan, ensureImages } from "./engine/apply.js";
export {
  HELPER_IMAGE,
  captureData,
  helperImage,
  snapshotFiles,
  snapshotProblem,
  stageData,
} from "./engine/data.js";
export { beginRestore, checkDeletions, finishRestore, rollBackRestores } from "./engine/restore.js";
export {
  type SeedContent,
  type SeedStatus,
  acknowledgeSeed,
  dataIdentity,
  readSeeds,
  seedFields,
  seedStatus,
  setSeedFields,
  volumeNames,
} from "./engine/seed.js";
export { fileBytes, findDamagedFiles } from "./engine/generated-files.js";
export { checkMounts } from "./engine/mounts.js";
export { probeOnce } from "./engine/probes.js";
export {
  type VolumeBinding,
  bindVolumes,
  plannedServices,
  reconcile,
  servicesByKey,
} from "./engine/reconcile.js";
export type * from "./engine/runtime.js";
export { secretMasker } from "./engine/secrets.js";
export { instanceOfKey, stopServices } from "./engine/stop.js";
export {
  type OpenedSnapshot,
  type SnapshotFacts,
  SnapshotStore,
  checkSnapshotName,
} from "./state/snapshots.js";
export { updateProjectsRegistry } from "./state/registry.js";
export {
  type EnvFile,
  type EnvFileState,
  envValues,
  inspectEnvFile,
  renderEnvFiles,
} from "./env/files.js";
export { type MergedEnvironment, mergeEnvironment } from "./env/merge.js";
export { GENERATED_HEADER, envText, renderEnv } from "./env/render.js";
export { SHELL_NAMES, type ShellName, detectShell, isShellVariable } from "./env/shell.js";
export { renderTemplate } from "./template/render.js";

export {
  type PlanChanges,
  type ServiceChange,
  type VolumeChange,
  compareWithApplied,
  serviceRecords,
} from "./plan/changes.js";
export {
  MASK,
  type Plan,
  type PlannedEnv,
  type PlannedInstance,
  type PlannedService,
  redact,
} from "./plan/plan.js";
export {
  type ConnectedInstances,
  type ConnectionInput,
  type PlanInput,
  type PlanResult,
  applicationEnv,
  createPlan,
  instanceOutputs,
} from "./plan/planner.js";
export { type PortInterval, type PortProbe, SocketPortProbe } from "./plan/port-probe.js";
export { checkPins, portKey } from "./plan/ports.js";
export { type Selection, runningPeers, selectInstances } from "./plan/selection.js";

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
  Probe,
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
  type SnapshotEntry,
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
export {
  type HttpMockAdmin,
  type JournalEntry,
  type RawRequest,
  type RawStub,
  WireMockAdmin,
  waitForStubs,
} from "./mocks/admin.js";
export { publishFixtures, removeLeftovers } from "./mocks/fixtures.js";
export { type Difference, type ReceivedRequest, describeJournal } from "./mocks/journal.js";
export {
  type MockAdminFactory,
  baseAddress,
  mockAddress,
  settleRecordings,
} from "./mocks/reconcile.js";
export {
  CAPTURED_HEADERS,
  type Fixture,
  type RecordingRules,
  sanitizeRecording,
} from "./mocks/recording.js";
export { REDACTED, Redactor } from "./mocks/redactor.js";
export {
  type ApiDescription,
  type LockedSpec,
  specFile,
  specsDirOf,
} from "./resolve/api-descriptions.js";
export { type ImageRecord, verifyImageArchive } from "./portable/image-archive.js";
export {
  type CachedImage,
  ImageCache,
  type ImageTools,
  type WantedImage,
  archiveImage,
  checkArchive,
  importArchive,
  prepareImages,
  readRecord,
} from "./portable/image-cache.js";
export {
  type Bundle,
  type OpenBundle,
  bundledImages,
  openBundle,
  stageBundle,
  writeBundle,
} from "./portable/bundle.js";
export { mocksDirOf } from "./interpolation/asset-scope.js";

import { z } from "zod";
import { Action } from "./asset-manifest.js";
import {
  AssetName,
  AssetRefString,
  Digest,
  InstanceName,
  Key,
  NonEmpty,
  Platform,
  Port,
  Registries,
  RelativePath,
  SemVer,
  Settings,
  Timestamp,
  strict,
  uniqueBy,
} from "./common.js";

const HashedFiles = z
  .array(strict({ path: RelativePath, digest: Digest }))
  .superRefine(uniqueBy((file) => file.path, "file", "path"));

const ASSET_SOURCES = ["builtin", "file", "git", "npm"] as const;
export type AssetSource = (typeof ASSET_SOURCES)[number];

const LockEntry = strict({
  ref: AssetRefString,
  source: z.enum(ASSET_SOURCES),
  managedBy: InstanceName.optional().describe("Parent of a private dependency"),
  git: strict({
    url: NonEmpty,
    commit: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/, "expected a full commit hash"),
    subpath: RelativePath.optional(),
  }).optional(),
  npm: strict({
    package: NonEmpty,
    version: SemVer,
    integrity: z.string().regex(/^sha(256|384|512)-[A-Za-z0-9+/]+=*$/, "expected an SRI hash"),
  }).optional(),
  inputDigest: Digest,
  files: HashedFiles.min(1),
  manifest: strict({ name: AssetName, version: SemVer, digest: Digest }),
  images: z.record(
    AssetName,
    strict({
      ref: NonEmpty,
      digests: z
        .record(Platform, Digest)
        .refine((value) => Object.keys(value).length > 0, "needs at least one platform digest"),
    }),
  ),
  specs: z
    .array(strict({ url: NonEmpty, digest: Digest }))
    .superRefine(uniqueBy((spec) => spec.url, "URL", "url"))
    .optional()
    .describe("API descriptions from the internet, with everything they refer to"),
}).superRefine((entry, ctx) => {
  for (const source of ["git", "npm"] as const) {
    const expected = entry.source === source;
    if ((entry[source] !== undefined) === expected) continue;
    ctx.addIssue({
      code: "custom",
      path: [source],
      message: expected
        ? `source ${source} needs its immutable locator under \`${source}\``
        : `\`${source}\` does not apply to source ${entry.source}`,
    });
  }
});

/** lam.lock (specs/03 §2). Hashes only: no file contents, machine paths or approvals. */
export const LockFileSchema = strict({
  lockVersion: z.literal(1),
  assets: z.record(InstanceName, LockEntry),
});
export type LockFile = z.output<typeof LockFileSchema>;

const Checkpoint = z.looseObject({
  step: NonEmpty,
  status: z.enum(["started", "done", "failed"]),
  at: Timestamp,
});

const PendingOperation = z.looseObject({
  id: NonEmpty,
  kind: z.enum([
    "up",
    "down",
    "restart",
    "install",
    "uninstall",
    "seed",
    "reset",
    "snapshot",
    "restore",
    "mock",
  ]),
  startedAt: Timestamp,
  targets: z.array(InstanceName),
  checkpoints: z.array(Checkpoint).default([]),
  /** Remaining destructive work may only resume after the user confirms it. */
  needsConfirmation: z.boolean().default(false),
});
export type PendingOperation = z.output<typeof PendingOperation>;

/** What is known about the seed of an instance, apart from the data it belongs to. */
const seedRecord = {
  status: z.enum(["pending", "complete", "incomplete", "acknowledged"]),
  /** Step that failed, or that ran when lamctl was interrupted. */
  failedStep: NonEmpty.optional(),
};
const seedFacts = {
  seededAt: Timestamp.optional(),
  seedHash: Digest.optional(),
};

const InstanceState = z.looseObject({
  ...seedFacts,
  seed: z
    .looseObject({
      ...seedRecord,
      /** Identity of each volume by its logical name, or of each container without volumes. */
      volumes: z.record(AssetName, NonEmpty).default({}),
    })
    .optional(),
  /** Volumes that are being deleted. Set until all of them are gone. */
  deleting: z.array(NonEmpty).optional(),
  /** Set while restored data is tried out: what to go back to when that does not work. */
  restoring: z
    .looseObject({
      volumes: z.record(z.string(), NonEmpty).describe("Original volume by <instance>/<volume>"),
      seed: z.looseObject({}).describe("Seed fields of the original data"),
    })
    .optional(),
  managedBy: InstanceName.optional(),
  /** How many postStart steps succeeded since the containers last started. */
  postStart: z.looseObject({ generation: Digest, completed: z.int().min(0) }).optional(),
  /** Steps to run before the current containers stop. */
  preStop: z.array(Action).optional(),
  /** Container ports by `<service>.<port>`, for those steps. */
  containerPorts: z.record(z.string(), Port).optional(),
  /** Instances that use this one as a provider. */
  consumers: z.array(InstanceName).optional(),
});

const ServiceState = z.looseObject({
  fingerprint: Digest,
  /** Digest of each part of the configuration, to tell what changed. */
  parts: z.record(z.string(), Digest).optional(),
  /** Name of the asset the service belongs to. */
  asset: AssetName.optional(),
  containerId: NonEmpty.optional(),
  dependsOn: z.array(NonEmpty).default([]),
});

const VolumeState = z.looseObject({
  /** Current Docker volume. It changes when a snapshot is restored into a new one. */
  name: NonEmpty,
  id: NonEmpty.optional(),
  compatibility: NonEmpty.optional(),
});

/** Keys such as `db.postgres` or `bus/sql`. */
const PortKey = z
  .string()
  .regex(/^[a-z][a-z0-9-]*\.[a-zA-Z][a-zA-Z0-9_-]*$/, "expected <instance>.<port>");
const ResourceKey = z
  .string()
  .regex(/^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/, "expected <instance>/<name>");

/** .lam/state.json (specs/03 §4). Fields added by later versions are preserved. */
export const StateFileSchema = z.looseObject({
  stateVersion: z.literal(1),
  projectId: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  projectPath: NonEmpty,
  runtime: NonEmpty.default("docker-compose"),
  ports: z.record(PortKey, Port).default({}),
  lastApplied: z.looseObject({ planHash: Digest, at: Timestamp }).nullish(),
  instances: z.record(InstanceName, InstanceState).default({}),
  services: z.record(ResourceKey, ServiceState).default({}),
  volumes: z.record(ResourceKey, VolumeState).default({}),
  generatedFiles: z.record(RelativePath, z.looseObject({ digest: Digest })).default({}),
  envFiles: z
    .record(RelativePath, z.looseObject({ digest: Digest }))
    .default({})
    .describe("Files of env.outputs as lamctl wrote them, relative to the project"),
  pendingOperation: PendingOperation.nullable().default(null),
  mocks: z
    .record(
      InstanceName,
      z.looseObject({
        mode: z.enum(["replay", "record"]),
        /** The API being recorded. */
        target: NonEmpty.optional(),
        startedAt: Timestamp.optional(),
      }),
    )
    .default({}),
});
export type StateFile = z.output<typeof StateFileSchema>;

const SnapshotEntry = z.looseObject({
  name: NonEmpty,
  createdAt: Timestamp,
  /** Size and digest of the archive. */
  size: z.int().min(0),
  digest: Digest,
  strategy: z.enum(["volume", "exec"]),
  asset: AssetName,
  manifestVersion: SemVer,
  /** Engine the data belongs to, by logical volume name. */
  compatibility: z.record(AssetName, NonEmpty),
  lamVersion: NonEmpty,
  seed: z.looseObject({ ...seedRecord, ...seedFacts }).nullable(),
  files: z
    .array(strict({ path: RelativePath, size: z.int().min(0), digest: Digest }))
    .min(1)
    .superRefine(uniqueBy((file) => file.path, "file", "path")),
});
export type SnapshotEntry = z.output<typeof SnapshotEntry>;

/** .lam/snapshots/<instance>/index.json */
export const SnapshotIndexSchema = z.looseObject({
  snapshotsVersion: z.literal(1),
  snapshots: z
    .array(SnapshotEntry)
    .superRefine(uniqueBy((entry) => entry.name, "snapshot", "name")),
});
export type SnapshotIndex = z.output<typeof SnapshotIndexSchema>;

/** ~/.lam/config.yaml. Consent is recorded here and never in a project. */
export const GlobalConfigSchema = strict({
  configVersion: z.literal(1).default(1),
  registries: Registries.default({}),
  cacheDir: NonEmpty.optional(),
  telemetry: z.literal("off").optional().describe("lamctl has no telemetry"),
  settings: Settings.default({}),
  acceptedEulas: z
    .array(strict({ id: Key, url: NonEmpty.optional(), acceptedAt: Timestamp }))
    .superRefine(uniqueBy((eula) => eula.id, "license", "id"))
    .default([]),
  generatorApprovals: z
    .array(
      strict({
        source: NonEmpty.describe("Identity of the asset source"),
        digest: Digest.describe("Digest over the generator and every file it depends on"),
        approvedAt: Timestamp,
      }),
    )
    .default([]),
});
export type GlobalConfig = z.output<typeof GlobalConfigSchema>;

/** ~/.lam/projects.json: known projects by ID (specs/03 §4). */
export const ProjectsRegistrySchema = z.looseObject({
  projectsVersion: z.literal(1),
  projects: z.record(
    z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    z.looseObject({ path: NonEmpty, lastAppliedAt: Timestamp.optional() }),
  ),
});
export type ProjectsRegistry = z.output<typeof ProjectsRegistrySchema>;

/** Index of every released built-in, by asset name and manifest version (specs/04 §5). */
export const ReleaseIndexSchema = strict({
  indexVersion: z.literal(1),
  assets: z.record(
    AssetName,
    z.record(
      SemVer,
      strict({
        manifest: Digest,
        generator: Digest.optional(),
        files: HashedFiles.min(1),
        package: strict({ name: NonEmpty, version: SemVer }),
      }),
    ),
  ),
});
export type ReleaseIndex = z.output<typeof ReleaseIndexSchema>;

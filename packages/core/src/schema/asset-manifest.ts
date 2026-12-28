import { z } from "zod";
import {
  AssetName,
  ContainerPathTemplate,
  Duration,
  EnvName,
  EnvNameTemplate,
  HeaderName,
  Key,
  NonEmpty,
  Platform,
  Port,
  PositiveDuration,
  PropertyNameTemplate,
  RegexSource,
  RelativePath,
  RelativePathTemplate,
  Scalar,
  SemVer,
  checkedString,
  strict,
} from "./common.js";

export const ASSET_API_VERSION = "lam.dev/v1";

/** Require exactly one of several fields. */
function exactlyOne(fields: readonly string[], what: string) {
  return (value: object, ctx: z.core.$RefinementCtx): void => {
    const present = fields.filter((field) => (value as Record<string, unknown>)[field] != null);
    if (present.length === 1) return;
    const listed = fields.map((field) => `\`${field}\``).join(", ");
    ctx.addIssue({
      code: "custom",
      message:
        present.length === 0
          ? `${what} needs one of ${listed}`
          : `${what} must have only one of ${listed}, found ${present.join(" and ")}`,
    });
  };
}

const PARAMETER_TYPES = ["string", "integer", "number", "boolean", "array", "object"] as const;
export type ParameterType = (typeof PARAMETER_TYPES)[number];

/** A parameter, described by a subset of JSON Schema. `required` is a boolean at every level. */
export interface ParameterDefinition {
  type: ParameterType | ParameterType[];
  default?: unknown;
  enum?: unknown[] | undefined;
  items?: ParameterDefinition | undefined;
  properties?: Record<string, ParameterDefinition> | undefined;
  description?: string | undefined;
  minimum?: number | undefined;
  maximum?: number | undefined;
  pattern?: string | undefined;
  required?: boolean | undefined;
  secret?: boolean | undefined;
}

const ParameterName = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/, "parameter name must match ^[a-zA-Z][a-zA-Z0-9_]*$");

const ParameterDefinition: z.ZodType<ParameterDefinition, ParameterDefinition> = z
  .lazy(() =>
    strict({
      type: z.union([z.enum(PARAMETER_TYPES), z.array(z.enum(PARAMETER_TYPES)).min(1)]),
      default: z.unknown().optional(),
      enum: z.array(z.unknown()).min(1).optional(),
      items: ParameterDefinition.optional(),
      properties: z.record(ParameterName, ParameterDefinition).optional(),
      description: z.string().optional(),
      minimum: z.number().optional(),
      maximum: z.number().optional(),
      pattern: RegexSource.optional(),
      required: z.boolean().optional(),
      secret: z.boolean().optional(),
    }),
  )
  .meta({ id: "Parameter" });

const Command = z.array(z.string());
const NonEmptyCommand = Command.min(1, "a command needs at least one element");

const PROBE_KINDS = ["exec", "tcp", "http", "log"] as const;
export type ProbeKind = (typeof PROBE_KINDS)[number];

const probeShape = {
  exec: NonEmptyCommand.optional(),
  tcp: strict({ port: Key }).optional(),
  http: strict({
    port: Key,
    path: z.string().startsWith("/", "must start with /").default("/"),
    expectStatus: z.int().min(100).max(599).default(200),
  }).optional(),
  log: strict({ pattern: RegexSource }).optional(),
};

export const Probe = strict(probeShape).superRefine(exactlyOne(PROBE_KINDS, "a probe"));
export type Probe = z.output<typeof Probe>;

const Readiness = strict({
  ...probeShape,
  allOf: z.array(Probe).min(1, "allOf needs at least one probe").optional(),
  interval: PositiveDuration.default("1s"),
  timeout: PositiveDuration.default("3s"),
  retries: z.int().min(1).default(60),
  startPeriod: Duration.default("0s"),
}).superRefine(exactlyOne([...PROBE_KINDS, "allOf"], "readiness"));
export type Readiness = z.output<typeof Readiness>;

const FileEntry = strict({
  target: ContainerPathTemplate,
  source: checkedString((value) =>
    value.startsWith("./") ? undefined : "must start with ./ and be relative to the manifest",
  )
    .pipe(RelativePath)
    .optional(),
  template: z.string().optional(),
  generated: RelativePath.optional().describe("Path of a file the generator returns"),
  openapi: strict({
    document: ParameterName.describe("Parameter with the path or URL of the description"),
    validateRequests: ParameterName.optional().describe(
      "Boolean parameter; false removes what requests are checked against",
    ),
  })
    .optional()
    .describe("Folder with an API description as openapi.json, and everything it refers to"),
}).superRefine(exactlyOne(["source", "template", "generated", "openapi"], "a file entry"));

/** A mount whose source is an optional path parameter is left out when the parameter is. */
const MountEntry = strict(
  {
    source: RelativePathTemplate,
    target: ContainerPathTemplate,
    create: z.boolean().default(false).describe("Create an empty folder when it is missing"),
  },
  ["readOnly", "readonly", "read_only", "writable", "mode", "rw"],
);

/** Compose settings that would give a container access to the host or extra privileges. */
const FORBIDDEN_SERVICE_FIELDS = [
  "privileged",
  "network_mode",
  "networkMode",
  "cap_add",
  "capAdd",
  "security_opt",
  "securityOpt",
  "devices",
  "pid",
  "ipc",
  "userns_mode",
  "cgroup_parent",
  "extra_hosts",
  "volumes_from",
];

const MemorySize = z.string().regex(/^[1-9]\d*(Ki|Mi|Gi)$/, "expected a size such as 256Mi or 2Gi");

const Service = strict(
  {
    image: NonEmpty,
    allowLatest: z.boolean().default(false).describe("Allow an untagged or `latest` image"),
    env: z.record(EnvName, Scalar).default({}),
    command: Command.default([]).describe("Overrides the image command when not empty"),
    ports: z
      .array(
        strict({
          name: Key,
          container: Port,
          internal: Port.optional().describe(
            "Port other containers use, when it differs from the one behind the host port",
          ),
          preferredHost: Port.optional(),
          protocol: z.enum(["tcp", "udp"]).default("tcp"),
        }),
      )
      .default([]),
    volumes: z.array(strict({ name: AssetName, path: ContainerPathTemplate })).default([]),
    files: z.array(FileEntry).default([]),
    mounts: z.array(MountEntry).default([]),
    readiness: Readiness.optional(),
    resources: strict({
      memory: MemorySize.optional(),
    }).default({}),
    dependsOn: z.array(AssetName).default([]),
  },
  FORBIDDEN_SERVICE_FIELDS,
);
export type ServiceDefinition = z.output<typeof Service>;

const Output = z.union([
  Scalar,
  strict({
    value: Scalar,
    secret: z.boolean().default(false),
    description: z.string().optional(),
  }),
]);

const ACTION_KINDS = ["exec", "copyTo", "http", "wait"] as const;

export const Action = strict({
  name: NonEmpty.optional().describe("Shown when the step runs or fails"),
  exec: strict({ service: AssetName, command: NonEmptyCommand }).optional(),
  copyTo: strict({ service: AssetName, from: NonEmpty, to: ContainerPathTemplate }).optional(),
  http: strict({
    service: AssetName,
    port: Key,
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    path: z.string().startsWith("/", "must start with /").default("/"),
    headers: z.record(HeaderName, z.string()).default({}),
    body: z.string().optional(),
    expectStatus: z.int().min(100).max(599).default(200),
  }).optional(),
  wait: PositiveDuration.optional(),
}).superRefine(exactlyOne(ACTION_KINDS, "an action"));
export type Action = z.output<typeof Action>;

const DumpFile = z
  .string()
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/, "expected a plain file name such as dump.sql");

const Snapshot = strict({
  strategy: z.enum(["volume", "exec"]),
  dump: strict({ service: AssetName, command: NonEmptyCommand, stdoutTo: DumpFile }).optional(),
  restore: strict({
    service: AssetName,
    command: NonEmptyCommand,
    stdinFrom: DumpFile,
  }).optional(),
}).superRefine((value, ctx) => {
  const { strategy, dump, restore } = value;
  const fail = (message: string, path: string[]): void => {
    ctx.addIssue({ code: "custom", message, path });
  };
  if (strategy === "exec") {
    if (!dump) fail("strategy exec needs `dump`", ["dump"]);
    if (!restore) fail("strategy exec needs `restore`", ["restore"]);
    if (dump && restore && dump.stdoutTo !== restore.stdinFrom) {
      fail(`must be the file written by dump, "${dump.stdoutTo}"`, ["restore", "stdinFrom"]);
    }
  } else {
    if (dump) fail("`dump` is only used with strategy exec", ["dump"]);
    if (restore) fail("`restore` is only used with strategy exec", ["restore"]);
  }
});

const Seed = strict({
  accepts: z
    .record(Key, strict({ kind: z.enum(["file", "directory"]), glob: NonEmpty.optional() }))
    .refine((value) => Object.keys(value).length > 0, "declare at least one seed source"),
  run: z.array(Action).min(1, "declare at least one action"),
});

/** Blocks of default app-facing variables. Formats without their own block use `common`. */
export const ENV_BLOCKS = ["common", "dotenv", "shell", "json", "spring", "dotnet"] as const;
const envBlocks = strict({
  common: z.record(EnvNameTemplate, Scalar).optional(),
  dotenv: z.record(EnvNameTemplate, Scalar).optional(),
  shell: z.record(EnvNameTemplate, Scalar).optional(),
  json: z.record(EnvNameTemplate, Scalar).optional(),
  spring: z.record(PropertyNameTemplate, Scalar).optional(),
  dotnet: z.record(PropertyNameTemplate, Scalar).optional(),
});

const Spec = strict({
  versionParam: ParameterName.optional(),
  platforms: z.array(Platform).min(1).optional(),
  eula: strict({ id: AssetName, url: z.url({ protocol: /^https?$/ }), text: NonEmpty }).optional(),
  dockerMemory: MemorySize.optional().describe("Memory Docker should have for this asset"),
  parameters: z.record(ParameterName, ParameterDefinition).default({}),
  requires: z
    .array(
      strict({
        as: AssetName,
        asset: z
          .string()
          .regex(/^([a-z][a-z0-9-]*\/)?[a-z][a-z0-9-]*$/, "expected <name> or <registry>/<name>"),
        autoInstall: z.boolean().default(false),
      }),
    )
    .default([]),
  services: z
    .record(AssetName, Service)
    .refine((value) => Object.keys(value).length > 0, "declare at least one service"),
  outputs: z.record(ParameterName, Output).default({}),
  exports: z
    .record(
      ParameterName,
      strict({
        service: AssetName,
        path: ContainerPathTemplate,
        description: z.string().optional(),
      }),
    )
    .default({})
    .describe(
      "Files in a container that `lamctl outputs <instance> <name>` copies to this machine",
    ),
  env: envBlocks.default({}),
  shell: strict({ service: AssetName, command: NonEmptyCommand }).nullish(),
  ui: strict({
    service: AssetName,
    port: Key,
    path: z.string().startsWith("/", "must start with /").default("/"),
  }).nullish(),
  data: strict({
    seed: Seed.optional(),
    snapshot: Snapshot.optional(),
    compatibility: NonEmpty.optional(),
  }).default({}),
  hooks: strict({
    postStart: z.array(Action).default([]),
    preStop: z.array(Action).default([]),
  }).prefault({}),
  generator: RelativePath.refine(
    (value) => /^\.\/.+\.m?js$/.test(value),
    "expected a module next to the manifest, such as ./generator.mjs",
  ).nullish(),
});

/** Asset manifest, format lam.dev/v1 (specs/04). */
export const AssetManifestSchema = strict({
  apiVersion: z.literal(ASSET_API_VERSION),
  kind: z.literal("Asset"),
  metadata: strict({
    name: AssetName,
    version: SemVer,
    title: NonEmpty.optional(),
    description: z.string().optional(),
    tags: z.array(NonEmpty).default([]),
    homepage: z.url({ protocol: /^https?$/ }).optional(),
    license: NonEmpty.optional(),
    maintainers: z.array(NonEmpty).default([]),
  }),
  spec: Spec,
});
export type AssetManifest = z.output<typeof AssetManifestSchema>;
export type AssetSpec = AssetManifest["spec"];

/** Outputs may be written as a plain value or as an object with metadata. */
export function normalizeOutput(output: AssetSpec["outputs"][string]): {
  value: string | number | boolean;
  secret: boolean;
} {
  return typeof output === "object" ? output : { value: output, secret: false };
}

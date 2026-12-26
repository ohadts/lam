import { z } from "zod";
import {
  AssetRefString,
  EnvName,
  HeaderName,
  InstanceName,
  Key,
  NonEmpty,
  Port,
  ProjectName,
  PropertyName,
  RegexSource,
  Registries,
  RelativePath,
  Scalar,
  Settings,
  strict,
} from "./common.js";

export const ENV_FORMATS = [
  "dotenv",
  "shell",
  "json",
  "spring-properties",
  "spring-yaml",
  "dotnet-json",
] as const;
export type EnvFormat = (typeof ENV_FORMATS)[number];

export const RESERVED_INSTANCE_NAMES: readonly string[] = ["lam", "all", "self"];

/** Key inside `with:` that maps requirement aliases to provider instances (specs/04 §4). */
export const REQUIRES_KEY = "_requires";

const InstanceSpec = strict({
  use: AssetRefString.describe("Asset reference, such as postgres@16"),
  with: z
    .looseObject({ [REQUIRES_KEY]: z.record(Key, InstanceName).optional() })
    .default({})
    .describe("Parameters of the asset"),
  ports: z.record(Key, Port).default({}).describe("Host port pins by port name"),
  seed: z.record(Key, NonEmpty).optional().describe("Seed content by source name"),
  enabled: z.boolean().default(true).describe("false keeps the instance declared but not started"),
});
export type InstanceSpec = z.output<typeof InstanceSpec>;
export type InstanceSpecInput = z.input<typeof InstanceSpec>;

const EnvConfig = strict({
  outputs: z
    .array(strict({ format: z.enum(ENV_FORMATS), path: RelativePath }))
    .default([])
    .describe("Files lamctl writes"),
  vars: z.record(PropertyName, Scalar).default({}).describe("Extra or overriding variables"),
  include: z.array(InstanceName).optional().describe("Instances to export; default all enabled"),
  prefix: z.record(InstanceName, EnvName).default({}).describe("Variable prefix per instance"),
});

const MockRecord = strict({
  stripHeaders: z.array(HeaderName).default([]),
  redact: z.array(RegexSource).default([]).describe("Case-insensitive field patterns"),
  captureHeaders: z.array(HeaderName).default([]),
});

/** lam.yaml, version 1 (specs/03 §1). */
export const ProjectFileSchema = strict({
  lamVersion: z.literal(1),
  name: ProjectName,
  registries: Registries.default({}),
  assets: z.record(InstanceName, InstanceSpec).default({}),
  env: EnvConfig.prefault({}),
  profiles: z.record(Key, z.array(InstanceName)).default({}),
  settings: Settings.default({}),
  mockRecord: MockRecord.prefault({}),
});
export type ProjectFile = z.output<typeof ProjectFileSchema>;

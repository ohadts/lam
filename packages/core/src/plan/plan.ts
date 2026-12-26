import type { Evaluated } from "../interpolation/evaluate.js";
import type { Probe } from "../schema/asset-manifest.js";
import type { AssetSource } from "../schema/machine-files.js";
import type { EnvFormat } from "../schema/project-file.js";
import { isRecord } from "../util/data.js";
import type { Protocol } from "./port-probe.js";

/**
 * Everything that should run, fully resolved and independent of the runtime. A plan contains
 * secrets: pass it through `redact` before showing or logging any part of it. Every value that
 * could be secret is an `Evaluated`, which is how `redact` finds it.
 */
export interface Plan {
  planVersion: 1;
  /** Digest over everything that matters, without machine-specific paths. */
  hash: string;
  project: { id: string; name: string; dir: string };
  platform: string;
  bindAddress: string;
  profile?: string;
  instances: PlannedInstance[];
  env: PlannedEnv;
}

export interface PlannedInstance {
  name: string;
  asset: { name: string; version: string; source: AssetSource; digest: string };
  /** Owner of a private instance lamctl added (specs/04 §4). */
  managedBy?: string;
  /** In start order: a service comes after the ones it depends on. */
  services: PlannedService[];
  outputs: { host: Record<string, Evaluated>; internal: Record<string, Evaluated> };
  shell?: { service: string; command: Evaluated };
  ui?: { service: string; url: string };
  hooks: { postStart: Evaluated[]; preStop: Evaluated[] };
  /** Values of secret parameters, which may show up inside other text such as logs. */
  secrets: Evaluated[];
  /** Seed content of the project, when lam.yaml names some. */
  seed?: {
    sources: { name: string; path: string; kind: "file" | "directory"; glob?: string }[];
    steps: Evaluated[];
  };
  /** How snapshots are taken. */
  snapshot: { strategy: "volume" } | { strategy: "exec"; dump: DumpStep; restore: DumpStep };
  /** Identifies which engine versions can use the same stored data. */
  compatibility?: Evaluated;
}

/** A command that writes the data to its output, or reads it from its input. */
export interface DumpStep {
  service: string;
  command: Evaluated;
  file: string;
}

export interface PlannedService {
  /** `<instance>/<service>` */
  key: string;
  /** Name inside the project network. */
  hostname: string;
  /** `reference` includes the digest for the plan's platform. */
  image: { ref: string; digest: string; reference: string };
  env: Record<string, Evaluated>;
  /** Empty when the image's own command applies. */
  command: Evaluated[];
  ports: { name: string; container: number; host: number; protocol: Protocol }[];
  volumes: { key: string; name: string; target: string }[];
  /** Written below `.lam/` and mounted read-only. */
  files: PlannedMount[];
  /** Folders and files of the project, mounted read-only. */
  mounts: { source: string; target: string; create?: true }[];
  readiness?: PlannedReadiness;
  memory?: string;
  dependsOn: string[];
  /** Digests of the parts that require a new container when they change. */
  parts: Record<ServicePart, string>;
  fingerprint: string;
}

export const SERVICE_PARTS = [
  "image",
  "env",
  "command",
  "ports",
  "volumes",
  "files",
  "mounts",
  "resources",
] as const;
export type ServicePart = (typeof SERVICE_PARTS)[number];

export interface PlannedMount {
  target: string;
  /** Path below `.lam/`, with forward slashes. */
  path: string;
  directory: boolean;
  entries: PlannedFile[];
}

export interface PlannedFile {
  /** Path below `.lam/`, with forward slashes. */
  path: string;
  encoding: "utf8" | "base64";
  content: Evaluated;
}

export interface PlannedReadiness {
  probes: (Omit<Probe, "exec"> & { exec?: Evaluated })[];
  intervalMs: number;
  timeoutMs: number;
  retries: number;
  startPeriodMs: number;
}

export interface PlannedVariable extends Evaluated {
  /** Instance that provides it, or undefined for entries of `env.vars`. */
  instance?: string;
}

export interface PlannedEnv {
  /** Variables for each output format in use, and always for dotenv. */
  formats: Partial<Record<EnvFormat, Record<string, PlannedVariable>>>;
  /** Entries of `env.vars` left out because they refer to instances that are not selected. */
  omitted: { variable: string; instances: string[] }[];
}

export const MASK = "••••";

/**
 * Copy data for display: every `Evaluated` becomes its plain value, or a mask when it is secret.
 */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!isRecord(value)) return value;
  if (typeof value.secret === "boolean" && Object.hasOwn(value, "value")) {
    return value.secret ? MASK : redact(value.value);
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redact(child)]));
}

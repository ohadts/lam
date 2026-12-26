import type { Protocol } from "../plan/port-probe.js";
import type { Plan } from "../plan/plan.js";
import type { ImageMetadataSource } from "../resolve/sources.js";

/** What lamctl needs to know about the machine containers run on. */
export interface RuntimeInfo {
  version: string;
  /** Platform of the engine, such as linux/amd64. */
  platform: string;
  memoryBytes: number;
  /** How far the clock of the engine is ahead of this machine's. Left out when unknown. */
  clockSkewMs?: number;
}

export type ContainerStatus = "created" | "running" | "paused" | "restarting" | "exited" | "dead";

/** A container that belongs to a lamctl project, as its labels and the runtime describe it. */
export interface ObservedService {
  projectId: string;
  /** `<instance>/<service>` */
  key: string;
  containerId: string;
  containerName: string;
  status: ContainerStatus;
  exitCode: number;
  /** When the current run of the container started. */
  startedAt: string;
  /** When the run before that ended, if there was one. */
  previousEnd?: string;
  fingerprint?: string;
  asset?: string;
  version?: string;
  /** Project directory when the container was created. */
  projectPath?: string;
  ports: { container: number; host: number; protocol: Protocol }[];
}

export interface ObservedVolume {
  projectId: string;
  /** `<instance>/<volume>` */
  key: string;
  name: string;
  /** Differs between two volumes that had the same name one after the other. */
  id: string;
  compatibility?: string;
  projectPath?: string;
}

export interface ObservedNetwork {
  projectId: string;
  name: string;
  projectPath?: string;
}

/** Resources with lamctl labels. Those whose labels are incomplete are only named. */
export interface Observation {
  services: ObservedService[];
  volumes: ObservedVolume[];
  networks: ObservedNetwork[];
  unknown: string[];
}

export interface LogLine {
  service: string;
  stream: "stdout" | "stderr";
  /** RFC 3339 with nanoseconds, or empty when the runtime gave none. */
  time: string;
  line: string;
}

export interface LogsOptions {
  follow?: boolean;
  /** A duration such as `10m`, or a time. */
  since?: string;
  tail?: number;
  signal?: AbortSignal;
}

export interface ExecOptions {
  /** `inherit` connects the command to the terminal of the user. */
  stdio?: "capture" | "inherit";
  /** Allocate a terminal inside the container. */
  tty?: boolean;
  timeoutMs?: number;
  /** File on this machine that receives the output, or that the command reads. */
  stdoutTo?: string;
  stdinFrom?: string;
  signal?: AbortSignal;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** What a container uses at this moment. */
export interface ServiceStats {
  /** One hundred for each processor that is busy. */
  cpuPercent: number;
  memoryBytes: number;
}

export type LocatedImage =
  /** `reference` is what a container must be created from, so that it gets the locked content. */
  { status: "present"; reference: string } | { status: "missing" };

export interface ImageOps extends ImageMetadataSource {
  /** Find the locked image locally. Throws when an image that claims to be it has other content. */
  locate(ref: string, digest: string): Promise<LocatedImage>;
  /** Download exactly the locked image. Only call this through the NetworkGate. */
  pull(
    ref: string,
    digest: string,
    onProgress?: (text: string) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * The bytes of the platform manifest with this digest, as the registry stores them. Undefined
   * when they are not cached and `fetch` is not set, which needs the NetworkGate.
   */
  manifest(
    ref: string,
    digest: string,
    options?: { fetch?: boolean; signal?: AbortSignal },
  ): Promise<Uint8Array | undefined>;
  /** Remember a manifest from elsewhere, so that `locate` recognises its image. */
  storeManifest(digest: string, manifest: Uint8Array): Promise<void>;
  /** The only name an archive gives its image. */
  archiveName(ref: string, digest: string): string;
  /** Write an archive that `load` accepts on every kind of image store. */
  save(ref: string, digest: string, path: string): Promise<void>;
  load(path: string): Promise<void>;
}

/** Everything `create` needs besides the plan. */
export interface PrepareInput {
  /** Runtime volume for each `<instance>/<volume>`, and whether it has to be created. */
  volumes: ReadonlyMap<string, { name: string; exists: boolean; compatibility: string }>;
  /** Reference to use for each service whose container may be created. */
  images: ReadonlyMap<string, string>;
}

/**
 * Runs containers (specs/01 §4). The engine decides what happens and in which order; a runtime
 * only carries out single steps, so that every driver behaves the same.
 */
export interface Runtime {
  readonly id: string;
  /** Throws `LAM_E_RUNTIME_UNAVAILABLE` when containers cannot run. */
  detect(): Promise<RuntimeInfo>;
  /** Resources of one project, or of all projects. */
  observe(projectId?: string): Promise<Observation>;
  /** Create the network and missing volumes, and write the definition of the services. */
  prepare(plan: Plan, input: PrepareInput): Promise<void>;
  /** Create and start new containers. Their dependencies are already ready. */
  create(plan: Plan, keys: readonly string[]): Promise<void>;
  start(containerIds: readonly string[]): Promise<void>;
  stop(containerIds: readonly string[]): Promise<void>;
  remove(containerIds: readonly string[]): Promise<void>;
  removeNetworks(names: readonly string[]): Promise<void>;
  removeVolumes(names: readonly string[]): Promise<void>;
  logs(services: readonly ObservedService[], options?: LogsOptions): AsyncIterable<LogLine>;
  /** By container ID. Takes as long as the measurement. */
  stats(containerIds: readonly string[]): Promise<Map<string, ServiceStats>>;
  exec(containerId: string, command: readonly string[], options?: ExecOptions): Promise<ExecResult>;
  copyTo(containerId: string, hostPath: string, target: string): Promise<void>;
  copyFrom(containerId: string, source: string, hostPath: string): Promise<void>;
  /**
   * Write everything in a volume to a tar file on this machine, or the other way round. Nothing
   * may use the volume. `image` is the reference of a local image with `tar`.
   */
  exportVolume(volume: string, image: string, hostPath: string): Promise<void>;
  importVolume(volume: string, image: string, hostPath: string): Promise<void>;
  readonly images: ImageOps;
}

/** Progress of an operation. The CLI turns events into text; core never prints. */
export type EngineEvent =
  | { type: "image.pull"; image: string }
  | { type: "image.progress"; image: string; text: string }
  | {
      type: "service.stop" | "service.remove" | "service.create" | "service.start";
      service: string;
    }
  | { type: "service.ready"; service: string; elapsedMs: number }
  | { type: "service.restart"; service: string; reason: string }
  | { type: "service.blocked"; service: string; by: string }
  | { type: "hook.run"; instance: string; step: string }
  | { type: "hook.skip"; instance: string; step: string; reason: string }
  | { type: "seed.start"; instance: string }
  | { type: "notice" | "warning"; text: string };

export type EventSink = (event: EngineEvent) => void;

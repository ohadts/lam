import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { LamError } from "@lam/core";
import {
  type ExecOptions,
  type ExecResult,
  type ImageOps,
  type LogLine,
  type LogsOptions,
  type Observation,
  type ObservedService,
  type ObservedVolume,
  type Plan,
  type PrepareInput,
  type Runtime,
  type ServiceStats,
  type RuntimeInfo,
  plannedServices,
} from "@lam/core";
import { fixtureDigests } from "./cli-output.js";
import { fakeImage, saveFakeImage } from "./fake-images.js";

async function filesBelow(path: string): Promise<Record<string, string>> {
  if (!(await stat(path)).isDirectory()) return { "": await readFile(path, "utf8") };
  const files: Record<string, string> = {};
  for (const name of (await readdir(path)).sort()) {
    for (const [inner, text] of Object.entries(await filesBelow(join(path, name)))) {
      files[inner === "" ? name : `${name}/${inner}`] = text;
    }
  }
  return files;
}

/** A runtime in memory. Tests script its behaviour and read what lamctl asked for. */
export class FakeRuntime implements Runtime {
  readonly id = "docker-compose";
  platform = "linux/amd64";
  memoryBytes = 8 * 1024 ** 3;
  /** Every change in order, such as `create db/main` or `exec db/main true`. */
  readonly calls: string[] = [];
  readonly containers = new Map<string, ObservedService>();
  readonly volumes = new Map<string, ObservedVolume>();
  readonly networks = new Map<string, { projectId: string; projectPath: string }>();
  readonly unknown: string[] = [];
  /** Lines each service has logged. */
  readonly logLines = new Map<string, LogLine[]>();
  /** Images available locally, as `<ref>@<digest>`. */
  readonly localImages = new Set<string>();
  /** Digests of the manifests lamctl has cached. */
  readonly manifests = new Set<string>();
  /** Names given by loaded archives. */
  readonly loadedNames = new Set<string>();
  clockSkewMs = 0;
  /** Called before a download. May throw or wait. */
  onPull: (ref: string, signal?: AbortSignal) => void | Promise<void> = () => undefined;
  /** Thrown by every call when set. */
  unavailable?: LamError;
  /** Result of a command. By default everything succeeds. */
  onExec: (service: string, command: readonly string[], input?: string) => Partial<ExecResult> =
    () => ({});
  /** Data by volume name. Volumes without an entry are empty. */
  readonly contents = new Map<string, string>();
  /** What was copied into containers: text by relative path, for each target. */
  readonly copied = new Map<string, Record<string, string>>();
  /** Called after volumes were created. May throw. */
  onPrepare: () => void = () => undefined;
  /** Called before a volume is deleted or copied. May throw. */
  onVolume: (action: "remove" | "export" | "import", name: string) => void = () => undefined;
  /** Called after a container was created or started. May change it or throw. */
  onStart: (service: ObservedService) => void = () => undefined;
  signal?: AbortSignal;
  /** What the last `prepare` was given. */
  prepared?: { plan: Plan; input: PrepareInput };
  #counter = 0;
  /** The images the last created containers used, by service. */
  readonly usedImages = new Map<string, string>();

  #check(): void {
    if (this.unavailable) throw this.unavailable;
    this.signal?.throwIfAborted();
  }

  #image(ref: string, digest: string) {
    const images = ["linux/amd64", "linux/arm64"].map((platform) => fakeImage(ref, platform));
    const found = images.find((image) => image.digest === digest);
    if (!found) throw new Error(`there is no image ${ref} with the digest ${digest}`);
    return found;
  }

  #startedAt(): string {
    return new Date(1_700_000_000_000 + ++this.#counter * 1000).toISOString();
  }

  /** The container of a service, which must exist. */
  get(key: string): ObservedService {
    const found = [...this.containers.values()].find((service) => service.key === key);
    if (!found) throw new Error(`there is no container for ${key}`);
    return found;
  }

  // The interface is asynchronous, and failures must arrive as rejections.
  /* eslint-disable @typescript-eslint/require-await */
  async detect(): Promise<RuntimeInfo> {
    this.#check();
    return {
      version: "fake",
      platform: this.platform,
      memoryBytes: this.memoryBytes,
      clockSkewMs: this.clockSkewMs,
    };
  }

  async observe(projectId?: string): Promise<Observation> {
    this.#check();
    const mine = (item: { projectId: string }) =>
      projectId === undefined || item.projectId === projectId;
    return structuredClone({
      services: [...this.containers.values()].filter(mine),
      volumes: [...this.volumes.values()].filter(mine),
      networks: [...this.networks].map(([name, network]) => ({ name, ...network })).filter(mine),
      unknown: projectId === undefined ? this.unknown : [],
    });
  }

  async prepare(plan: Plan, input: PrepareInput): Promise<void> {
    this.#check();
    this.prepared = { plan, input };
    const { volumes, images } = input;
    const { id: projectId, dir: projectPath } = plan.project;
    this.networks.set(`lam-${projectId}`, { projectId, projectPath });
    for (const [key, { name, exists, compatibility }] of volumes) {
      if (exists) continue;
      const id = `v${++this.#counter}`;
      this.volumes.set(name, { projectId, key, name, id, compatibility, projectPath });
      this.contents.delete(name);
    }
    this.onPrepare();
    for (const [key, reference] of images) this.usedImages.set(key, reference);
  }

  async create(plan: Plan, keys: readonly string[]): Promise<void> {
    this.#check();
    for (const service of plannedServices(plan)) {
      const { key, fingerprint, ports } = service;
      if (!keys.includes(key)) continue;
      const { asset } = plan.instances.find(({ services }) => services.includes(service))!;
      const container: ObservedService = {
        projectId: plan.project.id,
        key,
        containerId: `c${++this.#counter}`,
        containerName: `lam-${plan.project.id}-${service.hostname}-1`,
        status: "running",
        exitCode: 0,
        startedAt: this.#startedAt(),
        fingerprint,
        asset: asset.name,
        version: asset.version,
        projectPath: plan.project.dir,
        ports: ports.map(({ container: port, host, protocol }) => ({
          container: port,
          host,
          protocol,
        })),
      };
      this.calls.push(`create ${key}`);
      this.onStart(container);
      this.containers.set(container.containerId, container);
    }
  }

  #each(ids: readonly string[], verb: string, change: (service: ObservedService) => void): void {
    this.#check();
    for (const id of ids) {
      const service = this.containers.get(id);
      if (!service) continue;
      this.calls.push(`${verb} ${service.key}`);
      change(service);
    }
  }

  async start(ids: readonly string[]): Promise<void> {
    this.#each(ids, "start", (service) => {
      service.status = "running";
      service.startedAt = this.#startedAt();
      this.onStart(service);
    });
  }

  async stop(ids: readonly string[]): Promise<void> {
    this.#each(ids, "stop", (service) => {
      service.status = "exited";
      service.previousEnd = this.#startedAt();
    });
  }

  async remove(ids: readonly string[]): Promise<void> {
    this.#each(ids, "remove", (service) => this.containers.delete(service.containerId));
  }

  async removeNetworks(names: readonly string[]): Promise<void> {
    this.#check();
    for (const name of names) if (this.networks.delete(name)) this.calls.push(`rm network ${name}`);
  }

  async removeVolumes(names: readonly string[]): Promise<void> {
    this.#check();
    for (const name of names) {
      if (!this.volumes.has(name)) continue;
      this.onVolume("remove", name);
      this.volumes.delete(name);
      this.contents.delete(name);
      this.calls.push(`rm volume ${name}`);
    }
  }

  async exportVolume(volume: string, _image: string, hostPath: string): Promise<void> {
    this.#check();
    this.onVolume("export", volume);
    this.calls.push(`export ${volume}`);
    await writeFile(hostPath, this.contents.get(volume) ?? "");
  }

  async importVolume(volume: string, _image: string, hostPath: string): Promise<void> {
    this.#check();
    this.onVolume("import", volume);
    this.calls.push(`import ${volume}`);
    this.contents.set(volume, await readFile(hostPath, "utf8"));
  }

  async *logs(
    services: readonly ObservedService[],
    { since, tail }: LogsOptions = {},
  ): AsyncIterable<LogLine> {
    this.#check();
    for (const { key } of services) {
      const lines = (this.logLines.get(key) ?? []).filter(
        ({ time }) => since === undefined || !since.includes("T") || time >= since,
      );
      yield* tail === undefined ? lines : lines.slice(-tail);
    }
  }

  async stats(ids: readonly string[]): Promise<Map<string, ServiceStats>> {
    this.#check();
    return new Map(ids.map((id) => [id, { cpuPercent: 1.5, memoryBytes: 64 * 1024 ** 2 }]));
  }

  async exec(
    containerId: string,
    command: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    this.#check();
    options.signal?.throwIfAborted();
    const service = this.containers.get(containerId)!;
    this.calls.push(`exec ${service.key} ${command.join(" ")}`);
    const input = options.stdinFrom && (await readFile(options.stdinFrom, "utf8"));
    const result = {
      exitCode: 0,
      stdout: "",
      stderr: "",
      ...this.onExec(service.key, command, input),
    };
    if (options.stdoutTo === undefined) return result;
    await writeFile(options.stdoutTo, result.stdout);
    return { ...result, stdout: "" };
  }

  async copyTo(containerId: string, hostPath: string, target: string): Promise<void> {
    this.#check();
    this.copied.set(target, await filesBelow(hostPath));
    this.calls.push(`copyTo ${this.containers.get(containerId)!.key} ${target}`);
  }

  async copyFrom(containerId: string, source: string, hostPath: string): Promise<void> {
    this.#check();
    this.calls.push(`copyFrom ${containerId}:${source}`);
    await writeFile(hostPath, `content of ${source}\n`);
  }

  readonly images: ImageOps = {
    resolve: async (ref) => {
      this.#check();
      this.calls.push(`resolve ${ref}`);
      return fixtureDigests([ref])[ref]!;
    },
    locate: async (ref, digest) => {
      this.#check();
      const reference = `${ref}@${digest}`;
      const loaded =
        this.manifests.has(digest) && this.loadedNames.has(this.images.archiveName(ref, digest));
      return loaded || this.localImages.has(reference)
        ? { status: "present", reference }
        : { status: "missing" };
    },
    pull: async (ref, digest, _onProgress, signal) => {
      this.#check();
      this.calls.push(`pull ${ref}`);
      await this.onPull(ref, signal);
      this.localImages.add(`${ref}@${digest}`);
    },
    manifest: async (ref, digest, { fetch = false } = {}) => {
      this.#check();
      if (!fetch && !this.manifests.has(digest)) return undefined;
      if (fetch) this.calls.push(`manifest ${ref}`);
      this.manifests.add(digest);
      return Buffer.from(this.#image(ref, digest).manifest);
    },
    storeManifest: async (digest) => void this.manifests.add(digest),
    archiveName: (ref, digest) =>
      `lam.local/${ref.replaceAll(":", "-")}:${digest.slice("sha256:".length)}`,
    save: async (ref, digest, path) => {
      this.#check();
      this.calls.push(`save ${ref}`);
      await saveFakeImage(path, this.#image(ref, digest), this.images.archiveName(ref, digest));
    },
    load: async (path) => {
      this.#check();
      const names = /"RepoTags":\["([^"]+)"/.exec(await readFile(path, "latin1"))!;
      this.calls.push(`load ${names[1]!.replace(/:.*/, "")}`);
      this.loadedNames.add(names[1]!);
    },
  };
  /* eslint-enable @typescript-eslint/require-await */
}

import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import {
  type ContainerStatus,
  type ExecOptions,
  type ExecResult,
  LamError,
  type LogLine,
  type LogsOptions,
  type Observation,
  type ObservedService,
  type Plan,
  type PrepareInput,
  type Runtime,
  type ServiceStats,
  type RuntimeInfo,
  STATE_DIR,
  pathKind,
  plannedServices,
  writeFileAtomic,
} from "@lam/core";
import { LABEL, projectName, renderCompose } from "./compose.js";
import { Docker, type DockerOptions, isEngineDown, lastLines, notRunning } from "./docker.js";
import { DockerImages } from "./images.js";

/** Identifier of the docker compose driver, recorded as `runtime` in `.lam/state.json`. */
export const RUNTIME_ID = "docker-compose";

/** Seconds a container gets to end by itself. */
const STOP_TIMEOUT = "10";

export interface DockerRuntimeOptions extends DockerOptions {
  /** Folder for image manifests, below the cache of lamctl. */
  imageCacheDir: string;
  /** Added to everything the runtime creates. Used by lamctl's own tests. */
  labels?: Readonly<Record<string, string>>;
}

interface ContainerDetails {
  Id: string;
  Name: string;
  State: { Status: ContainerStatus; ExitCode: number; StartedAt: string; FinishedAt: string };
  Config: { Labels: Record<string, string> | null };
  HostConfig: { PortBindings: Record<string, { HostPort: string }[] | null> | null };
  NetworkSettings: { Ports: Record<string, { HostPort: string }[] | null> | null };
}

interface LabelledResource {
  Name: string;
  CreatedAt?: string;
  Labels: Record<string, string> | null;
}

/** Runs plans with Docker Compose v2 (specs/01 §4). */
export class DockerRuntime implements Runtime {
  readonly id = RUNTIME_ID;
  readonly images: DockerImages;
  readonly #docker: Docker;
  readonly #labels: Readonly<Record<string, string>>;

  constructor(options: DockerRuntimeOptions) {
    this.#docker = new Docker(options);
    this.images = new DockerImages(this.#docker, options.imageCacheDir);
    this.#labels = options.labels ?? {};
  }

  async detect(): Promise<RuntimeInfo> {
    const asked = Date.now();
    const [info, compose] = await Promise.all([
      this.#docker
        .try(["info", "--format", "{{json .}}"])
        .then((result) => ({ ...result, answered: Date.now() })),
      this.#docker.try(["compose", "version", "--short"]),
    ]);
    if (info.exitCode !== 0) throw this.#docker.failure(["info"], info.stderr);
    const data = JSON.parse(info.stdout) as {
      ServerVersion?: string;
      OSType?: string;
      Architecture?: string;
      MemTotal?: number;
      ServerErrors?: string[];
      SystemTime?: string;
    };
    if (!data.ServerVersion) throw notRunning(this.#docker.platform);
    if (data.OSType !== "linux") {
      throw new LamError("LAM_E_RUNTIME_UNAVAILABLE", "Docker runs Windows containers", {
        hint: "switch Docker Desktop to Linux containers",
      });
    }
    if (compose.exitCode !== 0 || !/^v?([2-9]|\d{2,})\./.test(compose.stdout.trim())) {
      throw new LamError("LAM_E_RUNTIME_UNAVAILABLE", "Docker Compose v2 is not installed", {
        hint: "install the compose plugin: https://docs.docker.com/compose/install/",
      });
    }
    return {
      version: data.ServerVersion,
      platform: `linux/${goArchitecture(data.Architecture ?? "")}`,
      memoryBytes: data.MemTotal ?? 0,
      ...skewOf(data.SystemTime, asked, info.answered),
    };
  }

  async observe(projectId?: string): Promise<Observation> {
    const filter = projectId === undefined ? LABEL.project : `${LABEL.project}=${projectId}`;
    const inspect = async <Item>(list: string[], show: string[]): Promise<Item[]> => {
      const names = lines(await this.#docker.run([...list, "--filter", `label=${filter}`]));
      if (names.length === 0) return [];
      const { stdout, stderr } = await this.#docker.try([...show, ...names]);
      // Something may disappear between the two calls. Then the rest is still listed.
      if (stdout.trim() === "") throw this.#docker.failure(show, stderr);
      return JSON.parse(stdout) as Item[];
    };
    const [containers, volumes, networks] = await Promise.all([
      inspect<ContainerDetails>(["ps", "-aq", "--no-trunc"], ["container", "inspect"]),
      inspect<LabelledResource>(["volume", "ls", "-q"], ["volume", "inspect"]),
      inspect<LabelledResource>(["network", "ls", "-q"], ["network", "inspect"]),
    ]);
    const result: Observation = { services: [], volumes: [], networks: [], unknown: [] };
    for (const container of containers) {
      const service = observedService(container);
      if (service) result.services.push(service);
      else result.unknown.push(container.Name.replace(/^\//, ""));
    }
    for (const { Name: name, Labels: labels, CreatedAt: created } of volumes) {
      const { [LABEL.instance]: instance, [LABEL.volume]: volume } = labels ?? {};
      if (!instance || !volume) {
        result.unknown.push(name);
        continue;
      }
      result.volumes.push({
        projectId: labels![LABEL.project]!,
        key: `${instance}/${volume}`,
        name,
        // Volumes of earlier versions of lamctl have no label for this.
        id: labels![LABEL.volumeId] ?? `${name}@${created}`,
        ...optional("compatibility", labels![LABEL.compatibility]),
        ...optional("projectPath", labels![LABEL.path]),
      });
    }
    for (const { Name: name, Labels: labels } of networks) {
      result.networks.push({
        projectId: labels![LABEL.project]!,
        name,
        ...optional("projectPath", labels![LABEL.path]),
      });
    }
    result.services.sort((a, b) => (a.key < b.key ? -1 : 1));
    result.volumes.sort((a, b) => (a.key < b.key ? -1 : 1));
    return result;
  }

  async prepare(plan: Plan, input: PrepareInput): Promise<void> {
    const { id, dir } = plan.project;
    const labels = (own: Record<string, string>): string[] =>
      Object.entries({ [LABEL.project]: id, [LABEL.path]: dir, ...own, ...this.#labels }).flatMap(
        ([label, value]) => ["--label", `${label}=${value}`],
      );
    const network = projectName(id);
    const known = await this.#docker.try(["network", "inspect", "--format", "{{.Name}}", network]);
    if (known.exitCode !== 0) {
      await this.#docker.run([
        "network",
        "create",
        ...labels({ [LABEL.instance]: "lam" }),
        network,
      ]);
    }
    const assets = new Map(plan.instances.map(({ name, asset }) => [name, asset]));
    await Promise.all(
      [...input.volumes].map(async ([key, { name, exists, compatibility }]) => {
        if (exists) return;
        const [instance, volume] = key.split("/") as [string, string];
        const asset = assets.get(instance)!;
        const own = labels({
          [LABEL.instance]: instance,
          [LABEL.volume]: volume,
          [LABEL.volumeId]: randomBytes(8).toString("hex"),
          [LABEL.asset]: asset.name,
          [LABEL.version]: asset.version,
          [LABEL.compatibility]: compatibility,
        });
        await this.#docker.run(["volume", "create", ...own, name]);
      }),
    );
    // Private, because it contains credentials.
    const text = renderCompose(plan, input, { os: this.#docker.platform, labels: this.#labels });
    await writeFileAtomic(composePath(plan), text, { mode: 0o600 });
  }

  async create(plan: Plan, keys: readonly string[]): Promise<void> {
    const services = plannedServices(plan).filter(({ key }) => keys.includes(key));
    const args = [
      "compose",
      "--project-name",
      projectName(plan.project.id),
      "--project-directory",
      join(plan.project.dir, STATE_DIR),
      "--file",
      composePath(plan),
      "--progress",
      "plain",
      "up",
      "--detach",
      "--no-deps",
      "--no-build",
      ...services.map(({ hostname }) => hostname),
    ];
    // Other instances of the project are not in the file. That is not a mistake.
    const env = { COMPOSE_IGNORE_ORPHANS: "true", COMPOSE_DISABLE_ENV_FILE: "1" };
    const { exitCode, stderr, stdout } = await this.#docker.try(args, { env });
    if (exitCode === 0) return;
    throw startFailed(services.map(({ key }) => key).join(", "), stderr || stdout);
  }

  async start(containerIds: readonly string[]): Promise<void> {
    const { exitCode, stderr } = await this.#docker.try(["start", ...containerIds]);
    if (exitCode !== 0) throw startFailed("a container", stderr);
  }

  async stop(containerIds: readonly string[]): Promise<void> {
    await this.#ignoringMissing(["stop", "--time", STOP_TIMEOUT, ...containerIds]);
  }

  async remove(containerIds: readonly string[]): Promise<void> {
    // --volumes only removes volumes without a name, which belong to one container.
    await this.#ignoringMissing(["rm", "--force", "--volumes", ...containerIds]);
  }

  async removeNetworks(names: readonly string[]): Promise<void> {
    if (names.length > 0) await this.#ignoringMissing(["network", "rm", ...names]);
  }

  async removeVolumes(names: readonly string[]): Promise<void> {
    if (names.length > 0) await this.#ignoringMissing(["volume", "rm", ...names]);
  }

  async *logs(
    services: readonly ObservedService[],
    { follow, since, tail, signal }: LogsOptions = {},
  ): AsyncIterable<LogLine> {
    const queue = new LineQueue();
    const stop = new AbortController();
    const signals = [stop.signal, ...(signal ? [signal] : [])];
    const readers = services.map(async ({ key, containerId }) => {
      const process = this.#docker.spawn(
        [
          "logs",
          "--timestamps",
          ...(follow ? ["--follow"] : []),
          ...(since === undefined ? [] : ["--since", since]),
          ...(tail === undefined ? [] : ["--tail", String(tail)]),
          containerId,
        ],
        { stdin: "ignore", buffer: false, cancelSignal: AbortSignal.any(signals) },
      );
      const read = async (stream: "stdout" | "stderr"): Promise<void> => {
        for await (const text of process.iterable({ from: stream, preserveNewlines: false })) {
          const [, time = "", line = ""] = /^(\d{4}-\S+Z) ?(.*)$/s.exec(String(text)) ?? [
            "",
            "",
            String(text),
          ];
          queue.push({ service: key, stream, time, line });
        }
      };
      await Promise.all([read("stdout"), read("stderr")]);
      await process;
    });
    const finished = Promise.allSettled(readers).then(() => queue.end());
    try {
      if (follow) yield* queue;
      else {
        await finished;
        const all: LogLine[] = [];
        for await (const line of queue) all.push(line);
        yield* all.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
      }
    } finally {
      stop.abort();
      await finished;
    }
  }

  async stats(containerIds: readonly string[]): Promise<Map<string, ServiceStats>> {
    const args = ["stats", "--no-stream", "--no-trunc", "--format", "{{json .}}"];
    const { stdout } = await this.#docker.try([...args, ...containerIds]);
    return new Map(lines(stdout).flatMap((line) => parseStats(line)));
  }

  async exec(
    containerId: string,
    command: readonly string[],
    { stdio = "capture", tty, timeoutMs, stdoutTo, stdinFrom, signal }: ExecOptions = {},
  ): Promise<ExecResult> {
    if (stdio === "capture") {
      const input = stdinFrom === undefined ? [] : ["--interactive"];
      return withFiles({ stdinFrom, stdoutTo }, (files) =>
        this.#docker.try(["exec", ...input, containerId, ...command], {
          ...files,
          ...(signal ? { signal } : {}),
          ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
        }),
      );
    }
    const flags = tty ? ["--interactive", "--tty"] : ["--interactive"];
    const { exitCode } = await this.#docker.spawn(["exec", ...flags, containerId, ...command], {
      stdio: "inherit",
      windowsHide: false,
    });
    return { exitCode: exitCode ?? 1, stdout: "", stderr: "" };
  }

  async copyTo(containerId: string, hostPath: string, target: string): Promise<void> {
    // The dot copies the content of a folder, also when the target exists.
    const source = (await pathKind(hostPath)) === "directory" ? join(hostPath, "/.") : hostPath;
    await this.#docker.run(["cp", source, `${containerId}:${target}`]);
  }

  async copyFrom(containerId: string, source: string, hostPath: string): Promise<void> {
    await this.#docker.run(["cp", `${containerId}:${source}`, hostPath]);
  }

  async exportVolume(volume: string, image: string, hostPath: string): Promise<void> {
    const mount = `type=volume,src=${volume},dst=/data,readonly,volume-nocopy`;
    await this.#copyVolume(volume, { stdoutTo: hostPath }, mount, image, ["-cf", "-", "."]);
  }

  async importVolume(volume: string, image: string, hostPath: string): Promise<void> {
    const mount = `type=volume,src=${volume},dst=/data,volume-nocopy`;
    // Owners by number: the helper image has other users than the image of the service.
    const args = ["-xpf", "-", "--numeric-owner"];
    await this.#copyVolume(volume, { stdinFrom: hostPath }, mount, image, args);
  }

  /** Run `tar` in a container of its own, with the volume as its only connection. */
  async #copyVolume(
    volume: string,
    files: { stdinFrom?: string; stdoutTo?: string },
    mount: string,
    image: string,
    args: readonly string[],
  ): Promise<void> {
    const labels = Object.entries({ [LABEL.helper]: "true", ...this.#labels });
    const command = [
      "run",
      "--rm",
      "--interactive",
      "--pull=never",
      "--network=none",
      ...labels.flatMap(([label, value]) => ["--label", `${label}=${value}`]),
      "--mount",
      mount,
      "--workdir=/data",
      image,
      "tar",
      ...args,
    ];
    const { exitCode, stderr } = await withFiles(files, (open) => this.#docker.try(command, open));
    if (exitCode === 0) return;
    if (isEngineDown(stderr)) throw this.#docker.failure(["run"], stderr);
    throw new LamError(
      "LAM_E_SNAPSHOT_FAILED",
      `copying the volume ${volume} failed: ${lastLines(stderr, 3)}`,
    );
  }

  async #ignoringMissing(args: readonly string[]): Promise<void> {
    const { exitCode, stderr } = await this.#docker.try(args);
    const problems = lines(stderr).filter((line) => !/no such|not found/i.test(line));
    if (exitCode !== 0 && problems.length > 0) throw this.#docker.failure(args, stderr);
  }
}

/** Open files for a program to read from and write to, and close them when it has ended. */
async function withFiles<Result>(
  { stdinFrom, stdoutTo }: { stdinFrom?: string | undefined; stdoutTo?: string | undefined },
  run: (files: { stdin?: number; stdout?: number }) => Promise<Result>,
): Promise<Result> {
  const input = stdinFrom === undefined ? undefined : await open(stdinFrom, "r");
  const output = stdoutTo === undefined ? undefined : await open(stdoutTo, "w", 0o600);
  try {
    return await run({
      ...(input ? { stdin: input.fd } : {}),
      ...(output ? { stdout: output.fd } : {}),
    });
  } finally {
    await input?.close();
    await output?.close();
  }
}

const UNITS: Record<string, number> = { B: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3 };

/** Read a line such as `{"ID":"…","CPUPerc":"0.02%","MemUsage":"40.69MiB / 15.5GiB"}`. */
export function parseStats(line: string): [string, ServiceStats][] {
  const { ID, CPUPerc, MemUsage } = JSON.parse(line) as Record<string, string>;
  const [, amount, unit = ""] = /^([\d.]+)([A-Za-z]+)/.exec(MemUsage ?? "") ?? [];
  const cpuPercent = Number.parseFloat(CPUPerc ?? "");
  // A container that has just stopped shows dashes.
  if (!ID || amount === undefined || !UNITS[unit] || Number.isNaN(cpuPercent)) return [];
  return [[ID, { cpuPercent, memoryBytes: Number(amount) * UNITS[unit] }]];
}

const composePath = (plan: Plan): string => join(plan.project.dir, STATE_DIR, "compose.yaml");

const lines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

function optional<Name extends string>(name: Name, value: string | undefined) {
  return (value ? { [name]: value } : {}) as Partial<Record<Name, string>>;
}

function goArchitecture(name: string): string {
  return { x86_64: "amd64", aarch64: "arm64" }[name] ?? name;
}

function observedService(container: ContainerDetails): ObservedService | undefined {
  const { Id, Name, State, Config, HostConfig, NetworkSettings } = container;
  const labels = Config.Labels ?? {};
  const { [LABEL.project]: projectId, [LABEL.instance]: instance, [LABEL.service]: name } = labels;
  if (!projectId || !instance || !name) return undefined;
  const bindings = State.Status === "running" ? NetworkSettings.Ports : HostConfig.PortBindings;
  return {
    projectId,
    key: `${instance}/${name}`,
    containerId: Id,
    containerName: Name.replace(/^\//, ""),
    status: State.Status,
    exitCode: State.ExitCode,
    startedAt: State.StartedAt,
    // Docker uses the year 1 for "never".
    ...(State.Status === "running" && !State.FinishedAt.startsWith("0001")
      ? { previousEnd: State.FinishedAt }
      : {}),
    ...optional("fingerprint", labels[LABEL.fingerprint]),
    ...optional("asset", labels[LABEL.asset]),
    ...optional("version", labels[LABEL.version]),
    ...optional("projectPath", labels[LABEL.path]),
    ports: Object.entries(bindings ?? {}).flatMap(([key, hosts]) => {
      const [port, protocol] = key.split("/");
      const host = hosts?.[0]?.HostPort;
      if (!host) return [];
      return [
        {
          container: Number(port),
          host: Number(host),
          protocol: protocol === "udp" ? "udp" : "tcp",
        },
      ];
    }),
  };
}

function startFailed(what: string, output: string): LamError {
  const port = /port is already allocated|ports are not available|address already in use/i;
  if (port.test(output)) {
    const number = /(?:\d+\.\d+\.\d+\.\d+|\]):(\d+)/.exec(output)?.[1];
    return new LamError(
      "LAM_E_PORT_IN_USE",
      `${what}: ${number ? `port ${number}` : "a host port"} is in use by another program`,
      { hint: "stop that program, or pin another port under ports: in lam.yaml" },
    );
  }
  return new LamError("LAM_E_SERVICE_FAILED", `${what} could not start: ${lastLines(output, 3)}`);
}

/** Hands lines from several producers to one consumer. */
class LineQueue implements AsyncIterable<LogLine> {
  readonly #lines: LogLine[] = [];
  #ended = false;
  #wake: () => void = () => undefined;

  push(line: LogLine): void {
    this.#lines.push(line);
    this.#wake();
  }

  end(): void {
    this.#ended = true;
    this.#wake();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<LogLine> {
    for (;;) {
      while (this.#lines.length > 0) yield this.#lines.shift()!;
      if (this.#ended) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
    }
  }
}

/** Compare clocks. The time of the engine was read at some moment between the two others. */
function skewOf(time: string | undefined, asked: number, answered: number) {
  const engine = Date.parse(time ?? "");
  if (Number.isNaN(engine)) return {};
  return { clockSkewMs: engine < asked ? engine - asked : Math.max(0, engine - answered) };
}

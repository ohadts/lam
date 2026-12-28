import { join } from "node:path";
import { LamError } from "../errors/lam-error.js";
import type { DumpStep, Plan, PlannedInstance, PlannedService } from "../plan/plan.js";
import type { SnapshotEntry } from "../schema/machine-files.js";
import { digestData } from "../util/digest.js";
import { writeGeneratedFiles } from "./generated-files.js";
import { waitUntilReady } from "./probes.js";
import { type VolumeBinding, servicesByKey } from "./reconcile.js";
import type { EventSink, ObservedService, Runtime } from "./runtime.js";
import { volumeNames } from "./seed.js";
import { dependencyLevels } from "./stop.js";

/** Copies volumes. Pinned here, because no lam.lock knows about it. */
export const HELPER_IMAGE = {
  ref: "busybox:1.37",
  digests: {
    "linux/amd64": "sha256:aa0fa572d0630601cc88d8f42cd617c4703cef2448bef4a1dbfdcd7c64c39e8a",
    "linux/arm64": "sha256:049bef498eca568213ceea298e0548f7c0fdf95aa5fd4e5e69688b8fc4b723a4",
  } as Readonly<Record<string, string>>,
};

export function helperImage(platform: string): { ref: string; digest: string } {
  const digest = HELPER_IMAGE.digests[platform];
  if (digest !== undefined) return { ref: HELPER_IMAGE.ref, digest };
  throw new LamError("LAM_E_PLATFORM_UNSUPPORTED", `snapshots do not work on ${platform}`, {
    hint: `they need ${Object.keys(HELPER_IMAGE.digests).join(" or ")}`,
  });
}

/** Files a snapshot of an instance consists of. */
export function snapshotFiles(instance: PlannedInstance): string[] {
  const { snapshot } = instance;
  if (snapshot.strategy === "exec") return [snapshot.dump.file];
  return volumeNames(instance)
    .map((name) => `${name}.tar`)
    .sort();
}

const failed = (message: string, cause?: unknown): LamError =>
  new LamError("LAM_E_SNAPSHOT_FAILED", message, { cause });

interface DataInput {
  runtime: Runtime;
  instance: PlannedInstance;
  /** Folder with the files of the snapshot. */
  dir: string;
  /** Reference of the helper image. */
  helper: string;
  mask: (text: string) => string;
  signal?: AbortSignal | undefined;
}

/**
 * Write the data of an instance into a folder. For a dump the containers must run; otherwise none
 * may use the volumes.
 */
export async function captureData({
  runtime,
  instance,
  dir,
  helper,
  mask,
  signal,
  volumes,
  containers,
}: DataInput & {
  volumes: ReadonlyMap<string, Pick<VolumeBinding, "name">>;
  containers: readonly ObservedService[];
}): Promise<void> {
  const { name, snapshot } = instance;
  if (snapshot.strategy === "volume") {
    for (const volume of volumeNames(instance)) {
      signal?.throwIfAborted();
      const source = volumes.get(`${name}/${volume}`)!.name;
      await runtime.exportVolume(source, helper, join(dir, `${volume}.tar`));
    }
    return;
  }
  const { service, file } = snapshot.dump;
  const container = containers.find(({ key }) => key === `${name}/${service}`);
  if (container?.status !== "running") throw failed(`${name}/${service} is not running`);
  const problem = await runDump(runtime, container, snapshot.dump, {
    stdoutTo: join(dir, file),
    mask,
    signal,
  });
  if (problem !== undefined) throw failed(`${name}: the dump failed: ${problem}`);
}

/** Run a dump or restore command. Returns what went wrong. */
async function runDump(
  runtime: Runtime,
  { containerId }: ObservedService,
  { command }: DumpStep,
  {
    mask,
    signal,
    ...files
  }: Pick<DataInput, "mask" | "signal"> & { stdoutTo?: string; stdinFrom?: string },
): Promise<string | undefined> {
  const { exitCode, stderr } = await runtime.exec(containerId, command.value as string[], {
    ...files,
    ...(signal ? { signal } : {}),
  });
  if (exitCode === 0) return undefined;
  const lines = stderr.trim().split("\n").slice(-5).join("\n");
  return mask(`exit code ${exitCode}${lines ? `: ${lines}` : ""}`);
}

/**
 * Why a snapshot does not fit an instance, if it does not. Only another major version of the same
 * manifest may be overridden (specs/04 §7).
 */
export function snapshotProblem(
  entry: SnapshotEntry,
  instance: PlannedInstance,
  volumes: ReadonlyMap<string, Pick<VolumeBinding, "compatibility">>,
  force: boolean,
): LamError | undefined {
  const { name, asset, snapshot } = instance;
  const incompatible = (what: string, hint: string): LamError =>
    new LamError(
      "LAM_E_SNAPSHOT_INCOMPATIBLE",
      `the snapshot ${entry.name} does not fit ${name}: ${what}`,
      { hint },
    );
  if (entry.asset !== asset.name) {
    return incompatible(
      `it was taken from ${entry.asset}, not ${asset.name}`,
      "restore a snapshot of the same asset",
    );
  }
  const major = (version: string): string => version.split(".")[0]!;
  if (major(entry.manifestVersion) !== major(asset.version) && !force) {
    return incompatible(
      `it was taken with version ${entry.manifestVersion} of the asset, and this is ${asset.version}`,
      "use --force to restore it anyway",
    );
  }
  const files = snapshotFiles(instance);
  const given = entry.files.map(({ path }) => path).sort();
  if (entry.strategy !== snapshot.strategy || files.join() !== given.join()) {
    return incompatible(
      `it contains ${given.join(", ")}, and ${files.join(", ")} is needed`,
      "use the version of the asset the snapshot was taken with",
    );
  }
  if (snapshot.strategy === "exec") return undefined;
  for (const volume of volumeNames(instance)) {
    const wanted = volumes.get(`${name}/${volume}`)!.compatibility;
    const stored = entry.compatibility[volume];
    if (stored === wanted) continue;
    return incompatible(
      `its data was written by ${stored ?? "an unknown engine"}, and ${name} runs ${wanted}`,
      "use the engine version the snapshot was taken with",
    );
  }
  return undefined;
}

/** Folder in which database images look for scripts that prepare an empty database. */
const INIT_SCRIPTS = "/docker-entrypoint-initdb.d";

/**
 * The instance as it runs while a dump is loaded: without init scripts, and with only the ports
 * its probes need, on numbers nobody else knows.
 */
function stagedInstance(instance: PlannedInstance, operation: string): PlannedInstance {
  const isInit = ({ target }: { target: string }): boolean =>
    target === INIT_SCRIPTS || target.startsWith(`${INIT_SCRIPTS}/`);
  const services = instance.services.map((service): PlannedService => {
    const probed = new Set(
      service.readiness?.probes.flatMap(({ tcp, http }) => (tcp ?? http)?.port ?? []),
    );
    return {
      ...service,
      ports: service.ports
        .filter(({ name }) => probed.has(name))
        .map((port) => ({ ...port, host: 0 })),
      files: service.files.filter((file) => !isInit(file)),
      mounts: service.mounts.filter((mount) => !isInit(mount)),
      // Never the one of the real service, so that a later run replaces the container.
      fingerprint: digestData([service.fingerprint, operation]),
    };
  });
  return { ...instance, services };
}

/**
 * Fill new volumes with the data of a snapshot. The current volumes stay as they are, and nothing
 * uses the new ones afterwards. When this fails, it leaves nothing behind.
 */
export async function stageData({
  runtime,
  plan,
  instance,
  dir,
  helper,
  images,
  current,
  operation,
  waitTimeoutMs,
  mask,
  emit,
  signal,
}: DataInput & {
  plan: Plan;
  /** Reference of the image of each service. */
  images: ReadonlyMap<string, string>;
  current: ReadonlyMap<string, VolumeBinding>;
  /** Makes the names of the new volumes unique. */
  operation: string;
  waitTimeoutMs: number;
  emit: EventSink;
}): Promise<Map<string, VolumeBinding>> {
  const { name, snapshot } = instance;
  const volumes = new Map(
    volumeNames(instance).map((volume) => {
      const key = `${name}/${volume}`;
      const { compatibility } = current.get(key)!;
      const id = `lam-${plan.project.id}-${name}-${volume}-${operation}`;
      return [key, { name: id, exists: false, compatibility }] as const;
    }),
  );
  const staged = stagedInstance(instance, operation);
  const staging: Plan = { ...plan, instances: [staged] };
  try {
    await runtime.prepare(staging, { volumes, images });
    if (snapshot.strategy === "volume") {
      for (const volume of volumeNames(instance)) {
        signal?.throwIfAborted();
        const target = volumes.get(`${name}/${volume}`)!.name;
        await runtime.importVolume(target, helper, join(dir, `${volume}.tar`));
      }
    } else {
      const containers = await startStaged(runtime, staging, staged, waitTimeoutMs, signal);
      emit({ type: "notice", text: `loading the dump into ${name}` });
      const { service, file } = snapshot.restore;
      const problem = await runDump(
        runtime,
        containers.get(`${name}/${service}`)!,
        snapshot.restore,
        { stdinFrom: join(dir, file), mask, signal },
      );
      if (problem !== undefined) throw failed(`loading the dump failed: ${problem}`);
      // Stopped properly, so that everything is on disk.
      await removeStaged(runtime, staging, staged, true);
    }
    return volumes;
  } catch (error) {
    try {
      await removeStaged(runtime, staging, staged, false);
      await runtime.removeVolumes([...volumes.values()].map((volume) => volume.name));
    } catch {
      // Not possible after Ctrl-C, for example. The next run reports what is left.
    }
    throw error;
  }
}

const stagedContainers = async (
  runtime: Runtime,
  { project }: Plan,
  { services }: PlannedInstance,
): Promise<Map<string, ObservedService>> => {
  const own = new Set(services.map(({ fingerprint }) => fingerprint));
  const all = servicesByKey(await runtime.observe(project.id));
  return new Map([...all].filter(([, { fingerprint }]) => own.has(fingerprint ?? "")));
};

async function startStaged(
  runtime: Runtime,
  plan: Plan,
  instance: PlannedInstance,
  waitTimeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<Map<string, ObservedService>> {
  const services = new Map(instance.services.map((service) => [service.key, service]));
  await writeGeneratedFiles(plan, new Set(services.keys()));
  let containers = new Map<string, ObservedService>();
  const graph = new Map([...services].map(([key, { dependsOn }]) => [key, dependsOn] as const));
  for (const level of dependencyLevels(graph)) {
    signal?.throwIfAborted();
    await runtime.create(plan, level);
    containers = await stagedContainers(runtime, plan, instance);
    for (const key of level) {
      const planned = services.get(key)!;
      const container = containers.get(key);
      if (!container) throw failed(`the container of ${key} disappeared`);
      // The runtime chose the port numbers.
      const ports = planned.ports.map((port) => ({
        ...port,
        host: container.ports.find((item) => item.container === port.container)?.host ?? 0,
      }));
      const result = await waitUntilReady({
        runtime,
        service: { ...planned, ports },
        container,
        bindAddress: plan.bindAddress,
        signal,
        timeoutMs: waitTimeoutMs,
        isRunning: async () =>
          (await stagedContainers(runtime, plan, instance)).get(key)?.status === "running",
      });
      if (result !== "ready") throw failed(`${key} did not become ready to load the dump`);
    }
  }
  return containers;
}

async function removeStaged(
  runtime: Runtime,
  plan: Plan,
  instance: PlannedInstance,
  gracefully: boolean,
): Promise<void> {
  const containers = await stagedContainers(runtime, plan, instance);
  const ids = [...containers.values()].map(({ containerId }) => containerId);
  if (ids.length === 0) return;
  if (gracefully) await runtime.stop(ids);
  await runtime.remove(ids);
}

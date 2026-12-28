import { LamError } from "../errors/lam-error.js";
import type { Action } from "../schema/asset-manifest.js";
import type { StateFile } from "../schema/machine-files.js";
import { actionService, describeAction, runAction } from "./hooks.js";
import type { EventSink, ObservedService, Runtime } from "./runtime.js";

export interface StopInput {
  runtime: Runtime;
  projectDir: string;
  bindAddress: string;
  /** Containers to stop and remove. */
  targets: readonly ObservedService[];
  /** Every container of the project, for steps that run in a neighbour. */
  all: readonly ObservedService[];
  state: StateFile;
  /** Carry on when a preStop step fails. Never deletes data. */
  force?: boolean;
  mask?: (text: string) => string;
  emit: EventSink;
  signal?: AbortSignal | undefined;
}

export const instanceOfKey = (key: string): string => key.slice(0, key.indexOf("/"));

/** Group services so that each one comes after everything it depends on. */
export function dependencyLevels(graph: ReadonlyMap<string, readonly string[]>): string[][] {
  const levels: string[][] = [];
  const depth = new Map<string, number>();
  const depthOf = (key: string): number => {
    const known = depth.get(key);
    if (known !== undefined) return known;
    depth.set(key, 0);
    const own = (graph.get(key) ?? []).filter((dependency) => graph.has(dependency));
    const result = own.length === 0 ? 0 : 1 + Math.max(...own.map(depthOf));
    depth.set(key, result);
    return result;
  };
  for (const key of graph.keys()) (levels[depthOf(key)] ??= []).push(key);
  return levels;
}

/**
 * Stop and remove containers, consumers before what they depend on. The preStop steps are the
 * ones recorded when the containers were created. A failing step keeps its instance running.
 * Entries of removed services disappear from `state`; volumes are never touched.
 */
export async function stopServices(input: StopInput): Promise<void> {
  const { runtime, targets, all, state, force, emit, signal } = input;
  const byKey = new Map(all.map((service) => [service.key, service]));
  const failures: LamError[] = [];
  const blocked = new Set<string>();
  const prepared = new Set<string>();
  const graph = new Map(
    targets.map(({ key }) => [key, state.services[key]?.dependsOn ?? []] as const),
  );
  for (const level of dependencyLevels(graph).reverse()) {
    signal?.throwIfAborted();
    for (const instance of new Set(level.map(instanceOfKey))) {
      if (prepared.has(instance)) continue;
      prepared.add(instance);
      try {
        await runPreStop(input, instance, byKey);
      } catch (error) {
        if (!(error instanceof LamError) || error.code !== "LAM_E_HOOK_FAILED") throw error;
        if (force) emit({ type: "warning", text: error.message });
        else {
          failures.push(error);
          blocked.add(instance);
        }
      }
    }
    const batch = level
      .filter((key) => !blocked.has(instanceOfKey(key)))
      .map((key) => byKey.get(key)!);
    const running = batch.filter(({ status }) => status === "running" || status === "restarting");
    for (const { key } of running) emit({ type: "service.stop", service: key });
    if (running.length > 0) await runtime.stop(running.map(({ containerId }) => containerId));
    if (batch.length > 0) await runtime.remove(batch.map(({ containerId }) => containerId));
    for (const { key } of batch) {
      delete state.services[key];
      emit({ type: "service.remove", service: key });
    }
  }
  if (failures.length > 0) {
    throw new LamError("LAM_E_HOOK_FAILED", failures.map(({ message }) => message).join("\n"), {
      hint: "fix the cause, or run lamctl down --force to stop anyway; data is kept either way",
    });
  }
}

async function runPreStop(
  { runtime, projectDir, bindAddress, state, emit, signal, mask = (text) => text }: StopInput,
  instance: string,
  all: ReadonlyMap<string, ObservedService>,
): Promise<void> {
  const record = state.instances[instance];
  const steps: readonly Action[] = record?.preStop ?? [];
  for (const [index, action] of steps.entries()) {
    const step = describeAction(action, index);
    const service = actionService(action);
    const container = service === undefined ? undefined : all.get(`${instance}/${service}`);
    if (service !== undefined && container?.status !== "running") {
      emit({ type: "hook.skip", instance, step, reason: `${service} is not running` });
      continue;
    }
    emit({ type: "hook.run", instance, step });
    try {
      await runAction(action, {
        runtime,
        instance,
        projectDir,
        bindAddress,
        container: (name) => all.get(`${instance}/${name}`),
        containerPort: (name, port) => record?.containerPorts?.[`${name}.${port}`],
        mask,
        signal,
      });
    } catch (error) {
      signal?.throwIfAborted();
      throw new LamError(
        "LAM_E_HOOK_FAILED",
        `${instance}: preStop ${step} failed: ${mask((error as Error).message)}`,
        { cause: error },
      );
    }
  }
}

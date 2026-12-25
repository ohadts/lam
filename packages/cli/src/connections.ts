import {
  type ConnectionInput,
  type EnvFormat,
  LamError,
  type LockResult,
  type ObservedService,
  type PlannedEnv,
  type StateFile,
  applicationEnv,
  instanceOfKey,
  lockProject,
  portKey,
  runningPeers,
  selectInstances,
} from "@lam/core";
import { type Context, type Project, createToolbox, previewState, readLock } from "./context.js";
import { inspectProject } from "./session.js";

type Ports = Record<string, number>;

/** Ports running containers use, by the names their manifests give them. */
export function observedPorts(
  { instances }: Pick<LockResult, "instances">,
  services: readonly ObservedService[],
): Ports {
  const result: Ports = {};
  for (const { key, status, ports } of services) {
    const instance = instanceOfKey(key);
    const asset = instances.get(instance)?.asset;
    const service = asset?.manifest.spec.services[key.slice(instance.length + 1)];
    if (status !== "running" || !service) continue;
    for (const { name, container, protocol } of service.ports) {
      const bound = ports.find(
        (port) => port.container === container && port.protocol === protocol,
      );
      if (bound) result[portKey(instance, name)] = bound.host;
    }
  }
  return result;
}

/** Whether the host port of everything an instance offers is known. */
export function hasPorts(
  { instances }: Pick<LockResult, "instances">,
  name: string,
  ports: Readonly<Ports>,
): boolean {
  const services = Object.values(instances.get(name)?.asset.manifest.spec.services ?? {});
  return services.every((service) =>
    service.ports.every((port) => ports[portKey(name, port.name)] !== undefined),
  );
}

export const runningInstances = (services: readonly ObservedService[]): Set<string> =>
  new Set(
    services.flatMap(({ key, status }) => (status === "running" ? [instanceOfKey(key)] : [])),
  );

/** How to reach the instances of a project, found out without starting or changing anything. */
export interface Connections {
  input: ConnectionInput;
  state: StateFile;
  running: ReadonlySet<string>;
  services: readonly ObservedService[];
  /** Ports in use, or those an instance had last time. */
  ports: Ports;
}

export async function readConnections(context: Context, project: Project): Promise<Connections> {
  const { runtime, resolver, gate, settings } = await createToolbox(context, project, {
    forceOffline: true,
  });
  const [{ state, services }, previous] = await Promise.all([
    inspectProject(context, project, runtime, { preview: true }).then(
      ({ state, observed }) => ({ state, services: observed.services }),
      async (error: unknown) => {
        if (!(error instanceof LamError) || error.code !== "LAM_E_RUNTIME_UNAVAILABLE") throw error;
        context.reporter.notice(`${error.message}; using the ports of the last run`);
        return { state: await previewState(context, project), services: [] };
      },
    ),
    readLock(project.dir),
  ]);
  const { instances, project: model } = await lockProject({
    doc: project.doc,
    project: project.model,
    previous,
    resolver,
    images: runtime.images,
    gate,
    platform: context.services.platform,
  });
  const running = runningInstances(services);
  const known = Object.entries(state.ports).filter(([key]) => !running.has(instanceOfPort(key)));
  const pins = Object.entries(project.model.assets).flatMap(([name, { ports }]) =>
    running.has(name)
      ? []
      : Object.entries(ports).map(([port, host]): [string, number] => [portKey(name, port), host]),
  );
  return {
    input: {
      project: model,
      projectDir: project.dir,
      projectId: state.projectId,
      instances,
      settings,
      hostEnv: context.env,
    },
    state,
    running,
    services,
    ports: {
      ...Object.fromEntries([...known, ...pins]),
      ...observedPorts({ instances }, services),
    },
  };
}

const instanceOfPort = (key: string): string => key.split(".")[0]!;

/** Variables of the selected instances and of others that run, with notes about what is missing. */
export function currentEnv(
  { reporter, flags: { profile } }: Context,
  { input, running, ports }: Connections,
  formats: readonly EnvFormat[] = [],
): PlannedEnv {
  const { project, instances } = input;
  const selected = selectInstances(project, { profile }, instances).instances;
  const wanted = [...selected, ...runningPeers(project, selected, running, profile, instances)];
  const names = wanted.filter((name) => {
    // Private instances have no variables.
    if (instances.get(name)?.managedBy !== undefined) return false;
    if (!hasPorts(input, name, ports)) {
      reporter.notice(`${name} is left out: it has not been started yet`);
      return false;
    }
    if (!running.has(name)) reporter.notice(`${name} is not running`);
    return true;
  });
  const env = applicationEnv(input, { names, ports }, formats);
  noteOmitted({ reporter }, env);
  return env;
}

export function noteOmitted({ reporter }: Pick<Context, "reporter">, env: PlannedEnv): void {
  for (const { variable, instances } of env.omitted) {
    reporter.notice(`${variable} is left out: it refers to ${instances.join(", ")}`);
  }
}

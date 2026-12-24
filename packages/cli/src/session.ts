import {
  type LockResult,
  type Observation,
  type ObservedService,
  type Plan,
  type PlanChanges,
  type Runtime,
  type RuntimeInfo,
  type Selection,
  type StateFile,
  StateStore,
  bindVolumes,
  cacheAssets,
  checkMounts,
  createPlan,
  findDamagedFiles,
  instanceOfKey,
  lockProject,
  portKey,
  reconcile,
  renderLock,
  selectInstances,
  writeFileAtomic,
} from "@lam/core";
import {
  type Context,
  type Project,
  type Toolbox,
  createToolbox,
  identify,
  lockPath,
  readLock,
} from "./context.js";

export interface RunOptions {
  targets?: readonly string[];
  /** Overrides the global flag. */
  profile?: string | undefined;
  recreate?: boolean;
  /** Change nothing at all: no files, no downloads (specs/01 §10). */
  preview?: boolean;
}

/** Everything known about a project before containers are touched. */
export interface Session {
  project: Project;
  toolbox: Toolbox;
  runtime: Runtime;
  info: RuntimeInfo;
  state: StateFile;
  observed: Observation;
  locked: LockResult;
  selection: Selection;
  plan: Plan;
  ports: Record<string, number>;
  volumes: ReturnType<typeof bindVolumes>;
  changes: PlanChanges;
}

/** State and resources of a project. With `preview`, a damaged state file stays where it is. */
export async function inspectProject(
  context: Context,
  project: Project,
  runtime: Runtime,
  { preview = false } = {},
): Promise<{ state: StateFile; observed: Observation }> {
  const store = new StateStore(project.dir);
  let known: StateFile | undefined;
  if (preview) {
    const inspection = await store.inspect();
    if (inspection.status === "ok") known = inspection.state;
  } else {
    const recovered = await store.recover();
    if (recovered.notice) context.reporter.warn(recovered.notice);
    known = recovered.state;
  }
  // Without state, labels may still tell which project this is.
  const all = known ? undefined : await runtime.observe();
  const labelled = [...(all?.services ?? []), ...(all?.volumes ?? [])].flatMap(
    ({ projectId, projectPath }) =>
      projectPath === undefined ? [] : [{ id: projectId, path: projectPath }],
  );
  const { state, notice } = await identify(context, project, known, labelled);
  if (notice && !preview) context.reporter.notice(notice);
  return { state, observed: await runtime.observe(state.projectId) };
}

/** Lock, plan and compare. The steps `up`, `diff`, `status` and others have in common. */
export async function prepareSession(
  context: Context,
  project: Project,
  { targets = [], profile = context.flags.profile, recreate = false, preview = false }: RunOptions,
): Promise<Session> {
  const { reporter, services, env } = context;
  const toolbox = await createToolbox(context, project, { forceOffline: preview });
  const { runtime, settings, resolver, gate, cache } = toolbox;
  const selection = selectInstances(project.model, { targets, profile });
  const [info, { state, observed }] = await Promise.all([
    runtime.detect(),
    inspectProject(context, project, runtime, { preview }),
  ]);
  const previous = await readLock(project.dir);
  const locked = await lockProject({
    doc: project.doc,
    project: project.model,
    previous,
    resolver,
    images: runtime.images,
    gate,
    platform: info.platform,
  });
  for (const notice of locked.notices) reporter.notice(notice);
  if (!preview) {
    const text = renderLock(locked.lock);
    if (!previous || renderLock(previous) !== text) {
      await writeFileAtomic(lockPath(project.dir), text);
    }
    await cacheAssets(cache, locked.instances);
  }

  const { assets } = project.model;
  // Ports of containers that this operation keeps, replaces or removes.
  const held = observed.services.filter(({ key, status }) => {
    const instance = instanceOfKey(key);
    const obsolete = !selection.scoped && !(assets[instance]?.enabled ?? false);
    return status === "running" && (selection.instances.includes(instance) || obsolete);
  });
  const { plan, statePatch } = await createPlan({
    project: project.model,
    projectDir: project.dir,
    projectId: state.projectId,
    instances: locked.instances,
    selection,
    allocatedPorts: { ...state.ports, ...observedPorts(locked, observed.services) },
    heldPorts: new Set(held.flatMap(({ ports }) => ports.map(({ host }) => host))),
    settings,
    platform: info.platform,
    hostEnv: env,
    probe: services.probe,
  });
  await checkMounts(plan);
  const damagedFiles = await findDamagedFiles(plan);
  return {
    project,
    toolbox,
    runtime,
    info,
    state,
    observed,
    locked,
    selection,
    plan,
    ports: statePatch.ports,
    volumes: bindVolumes(plan, observed, state),
    changes: reconcile({
      plan,
      project: project.model,
      scoped: selection.scoped,
      observed,
      state,
      damagedFiles,
      recreate,
    }),
  };
}

/** Ports running containers use, by the names their manifests give them. */
function observedPorts(
  { instances }: LockResult,
  services: readonly ObservedService[],
): Record<string, number> {
  const result: Record<string, number> = {};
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

export const stateWriter = (project: Project) => (state: StateFile) =>
  new StateStore(project.dir).write(state);

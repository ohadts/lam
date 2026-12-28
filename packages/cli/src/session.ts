import {
  type LockResult,
  type Observation,
  type Plan,
  type PlanChanges,
  type Runtime,
  type RuntimeInfo,
  type Selection,
  type StateFile,
  StateStore,
  bindVolumes,
  cacheAssets,
  checkDeletions,
  checkMounts,
  createPlan,
  findDamagedFiles,
  instanceOfKey,
  lockProject,
  reconcile,
  renderLock,
  rollBackRestores,
  runningPeers,
  selectInstances,
  settleRecordings,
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

import { newApprovals, saveApprovals } from "./generators.js";
import { requireLicenses } from "./licenses.js";
import { hasPorts, observedPorts, runningInstances } from "./connections.js";
import { type EnvFileChange, approveEnvFiles, planEnvFiles } from "./env-files.js";

export interface RunOptions {
  targets?: readonly string[];
  /** Overrides the global flag. `null` stands for no profile. */
  profile?: string | null | undefined;
  recreate?: boolean;
  /** Change nothing at all: no files, no downloads (specs/01 §10). */
  preview?: boolean;
  /** Env files the user agreed to replace. Collects further answers. */
  approved?: Set<string>;
  /** Approve the generators of the selected instances (specs/04 §5). */
  allowGenerators?: boolean;
  /** Instances whose data is about to be replaced, so that it does not have to be usable. */
  isReplaced?: (instance: string) => boolean;
  /** Leave the recording of this instance alone. */
  recording?: string;
  /** Use restored data that is not confirmed yet. Otherwise the original data is used again. */
  restoring?: boolean;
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
  envFiles: EnvFileChange[];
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
  {
    targets = [],
    profile = context.flags.profile,
    recreate = false,
    preview = false,
    approved,
    allowGenerators = false,
    isReplaced = () => false,
    restoring = false,
    recording,
  }: RunOptions,
): Promise<Session> {
  const { reporter, services, env } = context;
  const toolbox = await createToolbox(context, project, { forceOffline: preview });
  const { runtime, settings, resolver, gate, cache } = toolbox;
  const [info, { state, observed }] = await Promise.all([
    runtime.detect(),
    inspectProject(context, project, runtime, { preview }),
  ]);
  const rolledBack = restoring ? [] : rollBackRestores(state);
  if (rolledBack.length > 0 && !preview) {
    reporter.warn(
      `the restore of ${rolledBack.join(", ")} did not finish; going back to the original data`,
    );
  }
  if (!preview) {
    await endLostRecordings(context, project, state, observed.services, settings, recording);
  }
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

  const { project: model, instances } = locked;
  const named = profile ?? undefined;
  let selection = selectInstances(model, { targets, profile: named }, instances);
  if (!preview) await requireLicenses(context, locked, selection.instances, toolbox);
  const deletions = selection.instances.filter((name) => !isReplaced(name));
  for (const name of checkDeletions(state, observed, deletions)) {
    if (!preview)
      reporter.notice(`${name}: its data was not deleted, because lamctl was interrupted`);
  }
  const approvals = allowGenerators
    ? await newApprovals(project, instances, selection.instances, toolbox.generatorApprovals)
    : [];
  if (!preview) await saveApprovals(context, approvals);
  const generatorApprovals = [...toolbox.generatorApprovals, ...approvals];
  const inUse = observedPorts(locked, observed.services);
  const running = runningInstances(observed.services);

  const planFor = async (selection: Selection) => {
    // Ports of containers that this operation keeps, replaces or removes.
    const held = observed.services.filter(({ key, status }) => {
      const instance = instanceOfKey(key);
      const obsolete = !selection.scoped && !(model.assets[instance]?.enabled ?? false);
      return status === "running" && (selection.instances.includes(instance) || obsolete);
    });
    const others = runningPeers(model, selection.instances, running, named, instances);
    const peers = others.filter((name) => hasPorts(locked, name, inUse));
    const { plan, statePatch } = await createPlan({
      project: model,
      projectDir: project.dir,
      projectId: state.projectId,
      instances,
      selection,
      generatorApprovals,
      allocatedPorts: { ...state.ports, ...inUse },
      heldPorts: new Set(held.flatMap(({ ports }) => ports.map(({ host }) => host))),
      settings,
      platform: info.platform,
      hostEnv: env,
      probe: services.probe,
      peers: { names: peers, ports: inUse },
    });
    const changes = reconcile({
      plan,
      project: model,
      scoped: selection.scoped,
      observed,
      state,
      damagedFiles: await findDamagedFiles(plan),
      recreate: recreate || new Set(rolledBack),
    });
    return {
      plan,
      ports: statePatch.ports,
      changes,
      unknown: others.filter((name) => !peers.includes(name)),
    };
  };

  let planned = await planFor(selection);
  for (;;) {
    // Whoever uses a provider that is replaced has to stop and start with it.
    const replaced = planned.changes.services.flatMap(({ service, action }) =>
      action === "recreate" ? [instanceOfKey(service)] : [],
    );
    const consumers = [...running].filter((name) => {
      const { providers = {} } = instances.get(name) ?? {};
      return (
        model.assets[name]?.enabled &&
        !selection.instances.includes(name) &&
        Object.values(providers).some((provider) => replaced.includes(provider))
      );
    });
    if (consumers.length === 0) break;
    const { instances: names } = selectInstances(
      model,
      { targets: [...selection.instances, ...consumers] },
      instances,
    );
    selection = { ...selection, instances: names };
    planned = await planFor(selection);
  }
  const { plan, ports, changes, unknown } = planned;
  for (const name of unknown) {
    reporter.notice(`the variables of ${name} are left out: its ports have changed`);
  }
  const volumes = bindVolumes(plan, observed, state, isReplaced);
  for (const { key, name } of preview || restoring ? [] : observed.volumes) {
    const current = volumes.get(key)?.name;
    if (current === undefined || current === name || isReplaced(instanceOfKey(key))) continue;
    reporter.warn(
      `the volume ${name} is not in use; an interrupted lamctl restore left it behind. Delete it with docker volume rm ${name}`,
    );
  }
  await checkMounts(plan, { create: !preview });
  const envFiles = await planEnvFiles(project, plan.env, state);
  if (!preview) await approveEnvFiles(context, envFiles, approved);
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
    ports,
    volumes,
    changes,
    envFiles,
  };
}

/**
 * Settle recordings that ended without `lamctl mock replay`, see `settleRecordings`. Safe to repeat.
 */
export async function endLostRecordings(
  context: Context,
  project: Project,
  state: StateFile,
  services: Observation["services"],
  { offline, bindAddress }: Pick<Toolbox["settings"], "offline" | "bindAddress">,
  except?: string,
): Promise<void> {
  const { [except ?? ""]: own, ...mocks } = state.mocks;
  const others = { ...state, mocks };
  const createAdmin = context.services.mockAdmin;
  const { ended } = await settleRecordings({
    state: others,
    services,
    offline,
    bindAddress,
    createAdmin,
  });
  if (ended.length === 0) return;
  state.mocks = { ...others.mocks, ...(own ? { [except!]: own } : {}) };
  await stateWriter(project)(state);
  for (const name of ended) {
    const why = offline ? "lamctl is offline" : "its container was stopped or replaced";
    context.reporter.warn(
      `the recording of ${name} was discarded, because ${why}; it answers from its files again`,
    );
  }
}

export const stateWriter = (project: Project) => (state: StateFile) =>
  new StateStore(project.dir).write(state);

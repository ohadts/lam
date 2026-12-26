import {
  type EngineEvent,
  LamError,
  type LamErrorCode,
  type ObservedService,
  type ObservedVolume,
  type PlanChanges,
  type Plan,
  type SeedOptions,
  SnapshotStore,
  type StateFile,
  applyPlan,
  assertNotInUse,
  ensureImages,
  instanceOfKey,
  lamHome,
  licenseError,
  loadProjectsRegistry,
  missingLicenses,
  parseDuration,
  plannedServices,
  probeOnce,
  readSeeds,
  servicesByKey,
  stopServices,
  suggestionHint,
  updateProjectsRegistry,
  withProviders,
  withProjectLock,
} from "@lam/core";
import {
  type Context,
  type Project,
  createToolbox,
  openProject,
  previewState,
  readProject,
} from "../context.js";
import { confirm } from "../confirm.js";
import { warnAboutMemory } from "../licenses.js";
import { noteOmitted } from "../connections.js";
import { describeEnvFiles, envFileConflict, writeEnvFiles } from "../env-files.js";
import type { Reporter } from "../reporter.js";
import { table } from "../reporter.js";
import {
  type Session,
  endLostRecordings,
  inspectProject,
  prepareSession,
  stateWriter,
} from "../session.js";

export interface UpOptions {
  recreate?: boolean;
  allowGenerators?: boolean;
  waitTimeout?: string;
  dryRun?: boolean;
  /** False with --no-seed. */
  seed?: boolean;
}

export interface ApplyOptions {
  waitTimeout?: string;
  /** Null for operations that must not change data. */
  seeds?: Pick<SeedOptions, "mode" | "forced"> | null;
  /** This run finishes what `stopInstances` began. */
  continues?: boolean;
}

/** Turn progress of the engine into text. */
export function eventPrinter(reporter: Reporter): (event: EngineEvent) => void {
  return (event) => {
    switch (event.type) {
      case "image.pull":
        return reporter.notice(`pulling ${event.image}`);
      case "image.progress":
        return reporter.detail(`${event.image}: ${event.text}`);
      case "service.create":
        return reporter.notice(`starting ${event.service}`);
      case "service.start":
        return reporter.notice(`starting ${event.service} again`);
      case "service.stop":
        return reporter.notice(`stopping ${event.service}`);
      case "service.remove":
        return reporter.detail(`removed the container of ${event.service}`);
      case "service.ready":
        return reporter.detail(`${event.service} is ready (${Math.round(event.elapsedMs)} ms)`);
      case "service.restart":
        return reporter.notice(`restarting ${event.service}: ${event.reason}`);
      case "service.blocked":
        return reporter.warn(`${event.service} was not started: ${event.by} failed`);
      case "hook.run":
        return reporter.detail(`${event.instance}: running ${event.step}`);
      case "hook.skip":
        return reporter.notice(`${event.instance}: skipped preStop ${event.step}, ${event.reason}`);
      case "seed.start":
        return reporter.notice(`seeding ${event.instance}`);
      case "notice":
        return reporter.notice(event.text);
      case "warning":
        return reporter.warn(event.text);
    }
  };
}

const isLoopback = (address: string): boolean => /^(127\.|::1$|localhost$)/.test(address);

export async function up(
  context: Context,
  targets: readonly string[],
  options: UpOptions,
): Promise<void> {
  if (options.dryRun) return dryRun(context, targets, options);
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const session = await prepareSession(context, project, {
      targets,
      recreate: options.recreate ?? false,
      allowGenerators: options.allowGenerators ?? false,
    });
    const seeds = { mode: options.seed === false ? "skip" : "auto" } as const;
    const changed = await applySession(context, session, { ...options, seeds }, "up");
    await printStatus(context, session, changed);
  });
}

/** Start what a session planned. Requires the project lock. */
export async function applySession(
  context: Context,
  session: Session,
  { waitTimeout, seeds = { mode: "auto" }, continues = false }: ApplyOptions,
  kind: "up" | "restart" | "install" | "seed" | "reset" | "restore" | "snapshot" | "mock",
): Promise<boolean> {
  const { reporter, signal } = context;
  const { project, toolbox, runtime, plan, changes, observed, state, volumes, ports } = session;
  if (!isLoopback(plan.bindAddress)) {
    reporter.warn(
      `services are reachable from other machines, because settings.bindAddress is ${plan.bindAddress}`,
    );
  }
  const created = changes.services.filter(({ action }) => action === "create");
  const fresh = new Set(created.map(({ service }) => instanceOfKey(service)));
  warnAboutMemory(context, session.locked, fresh, session.info.memoryBytes);
  noteOmitted(context, plan.env);
  const dependents = changes.services.filter(({ reasons }) => reasons[0]?.startsWith("uses "));
  if (dependents.length > 0) {
    const names = [...new Set(dependents.map(({ service }) => instanceOfKey(service)))];
    reporter.notice(`also restarting ${names.join(", ")}: ${dependents[0]!.reasons[0]}`);
  }
  for (const { from, to } of changes.renames) {
    reporter.warn(
      `${from} looks renamed to ${to}. ${to} starts with empty storage; the data of ${from} is kept`,
    );
  }
  const retained = changes.volumes.filter(({ action }) => action === "retain");
  if (retained.length > 0) {
    reporter.detail(`kept data: ${retained.map(({ volume }) => volume).join(", ")}`);
  }
  const seedOptions = seeds && { ...seeds, contents: await readSeeds(plan) };
  let changed: boolean;
  try {
    ({ changed } = await applyPlan({
      runtime,
      gate: toolbox.gate,
      plan,
      changes,
      observed,
      volumes,
      state,
      save: stateWriter(project),
      kind,
      waitTimeoutMs:
        waitTimeout === undefined ? toolbox.settings.waitTimeoutMs : parseTimeout(waitTimeout),
      ports,
      continues,
      ...(seedOptions ? { seeds: seedOptions } : {}),
      writeOutputs: () =>
        writeEnvFiles(
          context,
          project,
          session.envFiles.map(({ file }) => file),
          state,
        ),
      emit: eventPrinter(reporter),
      signal,
    }));
  } catch (error) {
    if (signal?.aborted) throw await interrupted(context, session);
    throw error;
  }
  await rememberProject(context, state);
  if (Object.values(state.mocks).some(({ mode }) => mode === "record")) {
    const { services } = await runtime.observe(plan.project.id);
    await endLostRecordings(context, project, state, services, toolbox.settings);
    noteRecordings(context, state);
  }
  if (!changed && kind === "up") reporter.success("everything is already running");
  return changed;
}

/** A mock that records answers from the real API, which nobody should overlook. */
function noteRecordings({ reporter }: Context, { mocks }: StateFile): void {
  for (const [name, { mode, target }] of Object.entries(mocks)) {
    if (mode !== "record") continue;
    reporter.notice(
      `${name} is recording ${target ?? "its API"}; run lamctl mock replay ${name} to finish`,
    );
  }
}

function parseTimeout(text: string): number {
  if (/^[1-9]\d*(ms|s|m|h)$/.test(text)) return parseDuration(text);
  throw new LamError("LAM_E_USAGE", `--wait-timeout: "${text}" is not a duration`, {
    hint: "use a value such as 90s or 5m",
  });
}

/** Name what keeps running after Ctrl-C. */
async function interrupted(context: Context, { plan, project }: Session): Promise<LamError> {
  // The runtime in use has been cancelled, so this needs a new one.
  const { runtime } = await createToolbox({ ...context, signal: undefined }, project);
  const left = await runtime
    .observe(plan.project.id)
    .then(({ services }) => services.map(({ containerName }) => containerName))
    .catch(() => []);
  const names = left.length > 0 ? `; still there: ${left.join(", ")}` : "";
  return new LamError("LAM_E_INTERRUPTED", `interrupted${names}`);
}

/** List the project in `~/.lam/projects.json`, which says whose cached images are in use. */
export async function rememberProject(context: Context, state: StateFile): Promise<void> {
  const home = lamHome(context.env);
  const { projectId, projectPath: path, lastApplied } = state;
  const known = (await loadProjectsRegistry(home)).projects[projectId];
  if (known?.path === path && known.lastAppliedAt === lastApplied?.at) return;
  const { notice } = await updateProjectsRegistry(home, (registry) => {
    registry.projects[projectId] = {
      ...registry.projects[projectId],
      path,
      ...(lastApplied ? { lastAppliedAt: lastApplied.at } : {}),
    };
  });
  if (notice) context.reporter.warn(notice);
}

export interface ServiceStatus {
  service: string;
  state: ObservedService["status"] | "missing";
  health: "healthy" | "unhealthy" | "unknown";
  ports: { name: string | null; container: number; host: number }[];
  startedAt: string | null;
  containerId: string | null;
}

export async function describeServices(
  context: Context,
  session: Pick<Session, "runtime"> & { plan: Plan | undefined },
  projectId: string,
): Promise<ServiceStatus[]> {
  const { runtime, plan } = session;
  const { services } = await runtime.observe(projectId);
  const planned = new Map((plan ? plannedServices(plan) : []).map((item) => [item.key, item]));
  const rows = await Promise.all(
    services.map(async (container): Promise<ServiceStatus> => {
      const service = planned.get(container.key);
      const { status, key } = container;
      let health: ServiceStatus["health"] = status === "running" ? "unknown" : "unhealthy";
      if (service && plan && status === "running") {
        const { bindAddress } = plan;
        const { signal } = context;
        const ready = await probeOnce({ runtime, service, container, bindAddress, signal });
        health = ready ? "healthy" : "unhealthy";
      }
      return {
        service: key,
        state: status,
        health,
        ports: container.ports.map((port) => ({
          name: service?.ports.find((item) => item.container === port.container)?.name ?? null,
          container: port.container,
          host: port.host,
        })),
        startedAt: status === "running" ? container.startedAt : null,
        containerId: container.containerId,
      };
    }),
  );
  const present = new Set(rows.map(({ service }) => service));
  for (const key of planned.keys()) {
    if (present.has(key)) continue;
    rows.push({
      service: key,
      state: "missing",
      health: "unhealthy",
      ports: [],
      startedAt: null,
      containerId: null,
    });
  }
  return rows.sort((a, b) => (a.service < b.service ? -1 : 1));
}

function renderStatus(rows: readonly ServiceStatus[]): string {
  if (rows.length === 0) return "Nothing is running";
  return table(
    ["service", "state", "health", "ports", "uptime"],
    rows.map(({ service, state, health, ports, startedAt }) => [
      service,
      state,
      state === "running" ? health : "-",
      formatPorts(ports),
      startedAt === null ? "-" : formatUptime(startedAt),
    ]),
  );
}

export const formatPorts = (ports: ServiceStatus["ports"]): string =>
  ports.map(({ name, host }) => `${name ?? "port"}:${host}`).join(" ") || "-";

export function formatUptime(startedAt: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(startedAt)) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** Status after `up`: everything planned is ready, so nothing needs another probe. */
export async function printStatus(
  context: Context,
  { runtime, plan, observed, envFiles }: Session,
  changed: boolean,
): Promise<void> {
  const { services } = changed ? await runtime.observe(plan.project.id) : observed;
  const planned = new Map(plannedServices(plan).map((service) => [service.key, service]));
  const rows = services
    .filter(({ key }) => planned.has(key))
    .map((container): ServiceStatus => {
      const service = planned.get(container.key)!;
      return {
        service: container.key,
        state: container.status,
        health: "healthy",
        ports: service.ports.map(({ name, container: port, host }) => ({
          name,
          container: port,
          host,
        })),
        startedAt: container.startedAt,
        containerId: container.containerId,
      };
    });
  const { id, name, dir } = plan.project;
  const paths = envFiles.map(({ file }) => file.path);
  context.reporter.result(
    { project: { id, name, dir }, services: rows, envFiles: describeEnvFiles(envFiles) },
    [renderStatus(rows), ...(paths.length > 0 ? [`Variables: ${paths.join(", ")}`] : [])].join(
      "\n\n",
    ),
  );
}

export async function status(context: Context): Promise<void> {
  const project = await openProject(context.cwd);
  const { session, runtime, projectId } = await previewOrObserve(context, project);
  noteRecordings(context, session?.state ?? (await previewState(context, project)));
  const rows = await describeServices(context, { runtime, plan: session?.plan }, projectId);
  context.reporter.result(
    { project: { id: projectId, name: project.model.name, dir: project.dir }, services: rows },
    renderStatus(rows),
  );
}

/** A plan when there can be one. Containers can be shown and used without it. */
export async function previewOrObserve(context: Context, project: Project) {
  try {
    const session = await prepareSession(context, project, { preview: true });
    return { session, runtime: session.runtime, projectId: session.state.projectId };
  } catch (error) {
    const known = error instanceof LamError && error.code !== "LAM_E_RUNTIME_UNAVAILABLE";
    if (!known) throw error;
    context.reporter.warn(`health is unknown, because there is no valid plan: ${error.message}`);
    const { runtime } = await createToolbox(context, project);
    const { state } = await inspectProject(context, project, runtime, { preview: true });
    return { session: undefined, runtime, projectId: state.projectId };
  }
}

export interface DownOptions {
  volumes?: boolean;
  force?: boolean;
}

/** Names an instance may have: declared, or left over from an earlier lam.yaml. */
export function assertKnown(
  names: readonly string[],
  project: Project,
  running: Iterable<string>,
): void {
  const known = [...new Set([...Object.keys(project.model.assets), ...running])];
  for (const name of names) {
    if (known.includes(name)) continue;
    throw new LamError("LAM_E_SELECTION_INVALID", `there is no instance named \`${name}\``, {
      hint: suggestionHint(name, known, "instances"),
    });
  }
}

export const describeVolume = ({ key, name }: ObservedVolume): string => `${key} (${name})`;

/** Stop and remove containers of some instances, or of the whole project. */
export async function stopInstances(
  context: Context,
  project: Project,
  requested: readonly string[] | undefined,
  options: DownOptions & {
    kind: "down" | "restart" | "uninstall" | "reset" | "restore" | "snapshot";
    /** Volumes the user already agreed to delete. */
    discard?: readonly ObservedVolume[];
    /** Also offer to delete the snapshots. */
    snapshots?: boolean;
  },
): Promise<{ state: StateFile; stopped: string[]; volumes: string[]; cancelled: boolean }> {
  const { reporter, signal } = context;
  const { runtime, settings } = await createToolbox(context, project);
  const [, { state, observed }] = await Promise.all([
    runtime.detect(),
    inspectProject(context, project, runtime),
  ]);
  let names = requested;
  const continues = ["reset", "restore", "snapshot"].includes(options.kind);
  if (requested && (options.kind === "down" || options.kind === "uninstall")) {
    // Private instances go with the last one that uses them.
    names = withPrivate(requested, state);
    assertNotInUse(names, activeUses(state, observed.services), {
      verb: options.kind === "uninstall" ? "remove" : "stop",
      command: options.kind === "uninstall" ? "lamctl uninstall" : "lamctl down",
    });
  }
  const inScope = (key: string): boolean => names?.includes(instanceOfKey(key)) ?? true;
  assertKnown(
    requested ?? [],
    project,
    observed.services.map(({ key }) => instanceOfKey(key)),
  );
  const targets = observed.services.filter(({ key }) => inScope(key));
  const volumes =
    options.discard ?? (options.volumes ? observed.volumes.filter(({ key }) => inScope(key)) : []);
  const store = new SnapshotStore(project.dir);
  const owners = options.snapshots
    ? (await store.instances()).filter((name) => inScope(`${name}/`))
    : [];
  if (!options.discard && volumes.length + owners.length > 0) {
    const listed = [
      ...volumes.map(describeVolume),
      ...(await Promise.all(
        owners.map(async (name) => {
          const names = (await store.list(name)).map((entry) => entry.name);
          return `snapshots of ${name}: ${names.join(", ") || "none"}`;
        }),
      )),
    ];
    const agreed = await confirm(context, "Permanently delete this data?", listed);
    if (!agreed) return { state, stopped: [], volumes: [], cancelled: true };
  }
  const save = stateWriter(project);
  state.pendingOperation = {
    id: `${options.kind}-${Date.now()}`,
    kind: options.kind,
    startedAt: new Date().toISOString(),
    targets: [...new Set(targets.map(({ key }) => instanceOfKey(key)))],
    checkpoints: [],
    needsConfirmation: volumes.length > 0,
  };
  const affected = new Set(volumes.map(({ key }) => instanceOfKey(key)));
  await save(state);
  try {
    await stopServices({
      runtime,
      projectDir: project.dir,
      bindAddress: settings.bindAddress,
      targets,
      all: observed.services,
      state,
      force: options.force ?? false,
      emit: eventPrinter(reporter),
      signal,
    });
  } finally {
    await save(state);
  }
  const { services: left } = await runtime.observe(state.projectId);
  await endLostRecordings(context, project, state, left, settings);
  if (volumes.length > 0) {
    // Recorded first: data of which only a part is left must never be used.
    for (const name of affected) {
      const own = volumes.filter(({ key }) => instanceOfKey(key) === name);
      state.instances[name] = {
        ...state.instances[name],
        deleting: own.map((volume) => volume.name),
      };
    }
    await save(state);
    await runtime.removeVolumes(volumes.map(({ name }) => name));
    for (const { key } of volumes) delete state.volumes[key];
    for (const name of affected) delete state.instances[name];
  }
  for (const name of owners) await store.removeAll(name);
  if (targets.length === observed.services.length) {
    await runtime.removeNetworks(observed.networks.map(({ name }) => name));
    state.lastApplied = null;
  }
  // The others go on, and have only succeeded at the end of that.
  if (!continues) state.pendingOperation = null;
  await save(state);
  return {
    state,
    stopped: targets.map(({ key }) => key),
    volumes: volumes.map(({ key }) => key),
    cancelled: false,
  };
}

export async function down(
  context: Context,
  targets: readonly string[],
  options: DownOptions,
): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const { profile } = context.flags;
    const members = profile === undefined ? undefined : project.model.profiles[profile];
    if (profile !== undefined && !members) {
      throw new LamError("LAM_E_SELECTION_INVALID", `there is no profile named \`${profile}\``, {
        hint: suggestionHint(profile, Object.keys(project.model.profiles), "profiles"),
      });
    }
    const outside = members && targets.find((name) => !members.includes(name));
    if (outside !== undefined) {
      throw new LamError(
        "LAM_E_SELECTION_INVALID",
        `instance \`${outside}\` is not in the profile \`${profile}\``,
      );
    }
    const names = targets.length > 0 ? targets : members;
    const result = await stopInstances(context, project, names, { ...options, kind: "down" });
    const { stopped, volumes, cancelled } = result;
    if (cancelled) return;
    context.reporter.success(
      stopped.length === 0 && volumes.length === 0
        ? "nothing to stop"
        : `stopped ${stopped.join(", ") || "nothing"}; ${
            volumes.length > 0 ? `deleted the data of ${volumes.join(", ")}` : "data is kept"
          }`,
    );
    context.reporter.result({ stopped, deletedVolumes: volumes }, "");
  });
}

/** Which instances the running ones use, as recorded when they were started. */
function activeUses(
  { services }: StateFile,
  containers: readonly ObservedService[],
): [string, string[]][] {
  return containers
    .filter(({ status }) => status === "running" || status === "restarting")
    .map(({ key }): [string, string[]] => {
      const instance = instanceOfKey(key);
      const used = services[key]?.dependsOn.map(instanceOfKey) ?? [];
      return [instance, used.filter((name) => name !== instance)];
    });
}

/** Some instances and the private ones that belong to them. */
function withPrivate(names: readonly string[], { instances }: StateFile): string[] {
  return [
    ...withProviders(names, (owner) =>
      Object.keys(instances).filter((name) => instances[name]!.managedBy === owner),
    ),
  ];
}

/** Some instances and everything running that depends on them, directly or not. */
function withConsumers(names: readonly string[], state: StateFile): string[] {
  const found = new Set(names);
  // A set also visits what is added on the way.
  for (const name of found) {
    for (const [key, { dependsOn }] of Object.entries(state.services)) {
      if (dependsOn.some((item) => instanceOfKey(item) === name)) found.add(instanceOfKey(key));
    }
  }
  return [...found];
}

export async function restart(context: Context, targets: readonly string[]): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    // Check the plan first, so that a mistake in lam.yaml does not take running services down.
    const approved = new Set<string>();
    const before = await prepareSession(context, project, { targets, approved });
    const names =
      targets.length === 0 ? before.selection.instances : withConsumers(targets, before.state);
    await ensureImages(
      { runtime: before.runtime, gate: before.toolbox.gate, emit: eventPrinter(context.reporter) },
      plannedServices(before.plan).filter(({ key }) => names.includes(instanceOfKey(key))),
    );
    const consumers = names.filter((name) => !before.selection.instances.includes(name));
    if (consumers.length > 0) {
      context.reporter.notice(`also restarting ${consumers.join(", ")}, because of what they use`);
    }
    await stopInstances(context, project, names, { kind: "restart" });
    // Consumers may be outside the profile.
    const options = { targets: names, profile: null, approved };
    const session = await prepareSession(context, project, options);
    await printStatus(context, session, await applySession(context, session, {}, "restart"));
  });
}

interface Problem {
  code: LamErrorCode;
  message: string;
  hint: string;
}

function changesTable({ services, volumes }: PlanChanges): string {
  const rows = [
    ...services.map(({ service, action, reasons }) => [service, action, reasons.join(", ")]),
    ...volumes.map(({ volume, action }) => [`${volume} (data)`, action, ""]),
  ];
  return rows.length === 0 ? "Nothing to run" : table(["resource", "action", "reason"], rows);
}

/** Ports that differ from the ones in use or remembered. */
function portChanges({ ports, state, observed, plan }: Session) {
  const running = servicesByKey(observed);
  return plannedServices(plan)
    .flatMap(({ key, ports: planned }) =>
      planned.map(({ name, container, host }) => {
        const port = `${instanceOfKey(key)}.${name}`;
        const bound = running.get(key)?.ports.find((item) => item.container === container)?.host;
        return { port, from: bound ?? state.ports[port] ?? null, to: ports[port] ?? host };
      }),
    )
    .filter(({ from, to }) => from !== to);
}

export async function diff(context: Context, targets: readonly string[]): Promise<void> {
  const project = await openProject(context.cwd);
  const session = await prepareSession(context, project, { targets, preview: true });
  const ports = portChanges(session);
  const { changes } = session;
  const envFiles = describeEnvFiles(session.envFiles);
  noteOmitted(context, session.plan.env);
  context.reporter.result({ changes, ports, envFiles }, describeChanges(session, ports));
}

function describeChanges(
  { changes, envFiles }: Session,
  ports: ReturnType<typeof portChanges>,
): string {
  const files = envFiles.filter(({ action }) => action !== "unchanged");
  return [
    changesTable(changes),
    ...(ports.length > 0
      ? [ports.map(({ port, from, to }) => `port ${port}: ${from ?? "new"} -> ${to}`).join("\n")]
      : []),
    ...(files.length > 0
      ? [files.map(({ file, action }) => `${file.path}: ${action}`).join("\n")]
      : []),
    ...changes.renames.map(({ from, to }) => `${from} looks renamed to ${to}; its data stays`),
  ].join("\n\n");
}

async function dryRun(
  context: Context,
  targets: readonly string[],
  { recreate = false, allowGenerators = false }: UpOptions,
): Promise<void> {
  const project = await openProject(context.cwd);
  const session = await prepareSession(context, project, {
    targets,
    recreate,
    allowGenerators,
    preview: true,
  });
  const { changes, plan, runtime } = session;
  const { settings } = await createToolbox(context, project);
  const starting = new Set(
    changes.services
      .filter(({ action }) => action === "create" || action === "recreate")
      .map(({ service }) => service),
  );
  const problems: Problem[] = [];
  const downloads: string[] = [];
  for (const { key, image } of plannedServices(plan)) {
    if (!starting.has(key)) continue;
    try {
      const found = await runtime.images.locate(image.ref, image.digest);
      if (found.status === "present") continue;
      downloads.push(image.ref);
      if (!settings.offline) continue;
      problems.push({
        code: "LAM_E_OFFLINE_REQUIRED",
        message: `the image ${image.ref} is not available locally`,
        hint: "run lamctl pull while online",
      });
    } catch (error) {
      if (!(error instanceof LamError)) throw error;
      const { code, message, hint } = error;
      problems.push({ code, message, hint });
    }
  }
  const { locked, selection, toolbox } = session;
  const licenses = missingLicenses(
    locked.instances,
    selection.instances,
    toolbox.acceptedEulas,
    context.env,
  );
  if (licenses.length > 0) {
    const { code, message, hint } = licenseError(licenses);
    problems.push({ code, message, hint });
  }
  for (const change of context.flags.yes ? [] : session.envFiles) {
    const conflict = envFileConflict(change);
    if (!conflict) continue;
    const { code, message, hint } = conflict;
    problems.push({ code, message, hint });
  }
  const ports = portChanges(session);
  const envFiles = describeEnvFiles(session.envFiles);
  const data = { changes, ports, envFiles, downloads, problems };
  const [first] = problems;
  if (first) {
    throw new LamError(first.code, problems.map(({ message }) => message).join("\n"), {
      hint: first.hint,
      details: data,
    });
  }
  const pulls = downloads.map((ref) => `lamctl up will download ${ref}`);
  context.reporter.result(data, [describeChanges(session, ports), ...pulls].join("\n"));
}

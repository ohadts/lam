import { randomBytes } from "node:crypto";
import {
  LamError,
  type LockFile,
  type OpenedSnapshot,
  type PlannedInstance,
  type SnapshotEntry,
  SnapshotStore,
  StateStore,
  acknowledgeSeed,
  beginRestore,
  captureData,
  checkSnapshotName,
  dataIdentity,
  ensureImages,
  finishRestore,
  helperImage,
  instanceOfKey,
  plannedServices,
  readSeeds,
  rollBackRestores,
  secretMasker,
  seedStatus,
  snapshotProblem,
  stageData,
  volumeNames,
  withProjectLock,
} from "@lam/core";
import { confirm } from "../confirm.js";
import { runningInstances } from "../connections.js";
import { type Context, type Project, openProject, readLock, readProject } from "../context.js";
import { table } from "../reporter.js";
import { type Session, prepareSession, stateWriter } from "../session.js";
import { readCliVersion } from "../version.js";
import {
  applySession,
  assertKnown,
  describeVolume,
  eventPrinter,
  printStatus,
  stopInstances,
} from "./lifecycle.js";

/** Run a command that changes the project, while no other can. */
async function changeProject(
  context: Context,
  work: (project: Project) => Promise<void>,
): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => work(await readProject(dir)));
}

const usage = (message: string, hint: string): LamError =>
  new LamError("LAM_E_USAGE", message, { hint });

const listOf = (names: readonly string[]): string => names.join(", ");

/** Running instances that use some others, directly or not, in the order of the project. */
function activeConsumers({ observed, state, locked }: Session, names: readonly string[]): string[] {
  const running = runningInstances(observed.services);
  const uses = (name: string): string[] => [
    ...Object.values(locked.instances.get(name)?.providers ?? {}),
    ...Object.entries(state.services)
      .filter(([key]) => instanceOfKey(key) === name)
      .flatMap(([, { dependsOn }]) => dependsOn.map(instanceOfKey)),
  ];
  const found = new Set(names);
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const name of running) if (uses(name).some((item) => found.has(item))) found.add(name);
  }
  return [...found].filter((name) => !names.includes(name));
}

/** Those that can be started again: one that left lam.yaml cannot. */
const declared = ({ locked }: Session, names: readonly string[]): string[] =>
  names.filter((name) => locked.project.assets[name]?.enabled);

const describeConsumers = (session: Session, names: readonly string[]): string[] =>
  names.map((name) =>
    declared(session, [name]).length > 0
      ? `restart ${name}, which uses it and keeps its own data`
      : `stop ${name}, which uses it and is no longer in lam.yaml`,
  );

function plannedInstance({ plan }: Session, name: string): PlannedInstance {
  return plan.instances.find((instance) => instance.name === name)!;
}

const identityIn = ({ observed, volumes }: Session, instance: PlannedInstance) =>
  dataIdentity(instance, observed, volumes);

export interface SeedCommandOptions {
  force?: boolean;
  markSeeded?: boolean;
}

export async function seed(
  context: Context,
  targets: readonly string[],
  { force = false, markSeeded = false }: SeedCommandOptions,
): Promise<void> {
  if (force && markSeeded) {
    throw usage(
      "--force and --mark-seeded exclude each other",
      "--force runs the seed again, --mark-seeded only records that it is not needed",
    );
  }
  const { reporter } = context;
  await changeProject(context, async (project) => {
    const session = await prepareSession(context, project, { targets });
    const { plan, state } = session;
    for (const name of targets) {
      if (plannedInstance(session, name).seed) continue;
      throw new LamError("LAM_E_SELECTION_INVALID", `${name} has no seed in lam.yaml`, {
        hint: `add the files under assets.${name}.seed`,
      });
    }
    const chosen = plan.instances.filter(
      ({ name, seed }) => seed && (targets.length === 0 || targets.includes(name)),
    );
    const names = chosen.map(({ name }) => name);
    if (names.length === 0) {
      reporter.success("nothing to seed: no instance has a seed in lam.yaml");
      reporter.result({ seeded: [], acknowledged: [] }, "");
      return;
    }
    if (markSeeded) {
      const contents = await readSeeds(plan);
      for (const instance of chosen) {
        const content = contents.get(instance.name)!;
        if ("problem" in content) throw content.problem;
        acknowledgeSeed(state, instance.name, identityIn(session, instance), content.hash);
      }
      await stateWriter(project)(state);
      reporter.success(`marked as seeded, without changing data: ${listOf(names)}`);
      reporter.result({ seeded: [], acknowledged: names }, "");
      return;
    }
    const before = new Map(names.map((name) => [name, state.instances[name]?.seededAt]));
    const seeds = force
      ? ({ mode: "force", forced: new Set(names) } as const)
      : ({ mode: "auto" } as const);
    await applySession(context, session, { seeds }, "seed");
    const seeded = names.filter((name) => state.instances[name]?.seededAt !== before.get(name));
    reporter.success(
      seeded.length > 0
        ? `seeded ${listOf(seeded)}`
        : "nothing to seed; use --force to run a seed again",
    );
    reporter.result({ seeded, acknowledged: [] }, "");
  });
}

/** Whether an instance is one of `targets`, or a private one that belongs to them. */
function belongsTo(
  lock: LockFile | undefined,
  name: string | undefined,
  targets: readonly string[],
): boolean {
  if (name === undefined) return false;
  return targets.includes(name) || belongsTo(lock, lock?.assets[name]?.managedBy, targets);
}

export async function reset(context: Context, targets: readonly string[]): Promise<void> {
  const { reporter } = context;
  await changeProject(context, async (project) => {
    const approved = new Set<string>();
    const lock = await readLock(project.dir);
    const isReplaced = (name: string): boolean =>
      targets.length === 0 || belongsTo(lock, name, targets);
    let session = await prepareSession(context, project, { targets, approved, isReplaced });
    const names = session.selection.instances.filter(isReplaced);
    const consumers = activeConsumers(session, names);
    const restarted = declared(session, consumers);
    const scope = { targets: [...names, ...restarted], profile: null, approved };
    // Everything that can go wrong with lam.yaml has to show before data is deleted.
    if (restarted.length > 0) {
      session = await prepareSession(context, project, { ...scope, isReplaced });
    }
    const contents = await readSeeds(session.plan);
    for (const name of names) {
      const content = contents.get(name);
      if (content && "problem" in content) throw content.problem;
    }
    const { observed, runtime, toolbox, plan } = session;
    const own = ({ key }: { key: string }): boolean => names.includes(instanceOfKey(key));
    const volumes = observed.volumes.filter(own);
    if (volumes.length > 0 || observed.services.some(own)) {
      const agreed = await confirm(context, `Permanently delete the data of ${listOf(names)}?`, [
        ...volumes.map((volume) => `delete ${describeVolume(volume)}`),
        ...describeConsumers(session, consumers),
      ]);
      if (!agreed) return;
    }
    await ensureImages(
      { runtime, gate: toolbox.gate, emit: eventPrinter(reporter) },
      plannedServices(plan),
    );
    await stopInstances(context, project, [...names, ...consumers], {
      kind: "reset",
      discard: volumes,
    });
    try {
      const fresh = await prepareSession(context, project, scope);
      await applySession(context, fresh, { continues: true }, "reset");
      await printStatus(context, fresh, true);
    } catch (error) {
      reportStopped(context, restarted, names);
      throw error;
    }
  });
}

/** Say what is still down after a failure, and how to get it back. */
function reportStopped(
  { reporter }: Context,
  consumers: readonly string[],
  providers: readonly string[],
): void {
  if (consumers.length === 0) return;
  reporter.warn(
    `${listOf(consumers)} may still be stopped and kept all data; once ${listOf(providers)} works again, run lamctl up ${consumers.join(" ")}`,
  );
}

/** `[instance, name]`, where the instance is left out with --all. */
function splitArguments(
  [first, second]: readonly (string | undefined)[],
  all: boolean,
): { instance: string | undefined; name: string | undefined } {
  if (!all) return { instance: first, name: second };
  if (second !== undefined) {
    throw usage("--all does not go together with an instance", "leave out one of them");
  }
  return { instance: undefined, name: first };
}

/** The local time, such as 20261225-150102. */
function timeName(now = new Date()): string {
  const two = (value: number): string => String(value).padStart(2, "0");
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  return `${date}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}

interface Failure {
  instance: string;
  error: LamError;
}

/** Fail with what went wrong for some instances, together with what worked for the others. */
function partialFailure(failures: readonly Failure[], done: Record<string, unknown>): LamError {
  const [first] = failures;
  const message = failures.map(({ instance, error }) => {
    const { message: text } = error;
    return text.startsWith(instance) ? text : `${instance}: ${text}`;
  });
  return new LamError(first!.error.code, message.join("\n"), {
    hint: first!.error.hint,
    details: {
      ...done,
      failed: failures.map(({ instance, error }) => ({ instance, code: error.code })),
    },
  });
}

const summaryOf = (instance: string, entry: SnapshotEntry) => ({
  instance,
  name: entry.name,
  createdAt: entry.createdAt,
  size: entry.size,
  strategy: entry.strategy,
  asset: entry.asset,
  manifestVersion: entry.manifestVersion,
});

export async function snapshot(
  context: Context,
  given: readonly (string | undefined)[],
  { all = false }: { all?: boolean },
): Promise<void> {
  const { reporter } = context;
  const { instance, name = timeName() } = splitArguments(given, all);
  if (!all && instance === undefined) {
    throw usage("which instance?", "run lamctl snapshot <instance> [name], or use --all");
  }
  checkSnapshotName(name);
  await changeProject(context, async (project) => {
    const approved = new Set<string>();
    const targets = instance === undefined ? [] : [instance];
    const session = await prepareSession(context, project, { targets, approved });
    const store = new SnapshotStore(project.dir);
    const names = instance === undefined ? session.selection.instances : [instance];
    const skipped: { instance: string; reason: string }[] = [];
    const wanted: string[] = [];
    for (const item of names) {
      const identity = Object.values(identityIn(session, plannedInstance(session, item)));
      const stateless = volumeNames(plannedInstance(session, item)).length === 0;
      if (stateless) skipped.push({ instance: item, reason: "it keeps no data" });
      else if (identity.includes(undefined)) {
        skipped.push({ instance: item, reason: "it has no data yet" });
      } else wanted.push(item);
    }
    for (const item of wanted) await store.assertFree(item, name);
    for (const { instance: item, reason } of skipped) {
      reporter.notice(`skipped ${item}: ${reason}`);
    }
    const taken: ReturnType<typeof summaryOf>[] = [];
    const failures: Failure[] = [];
    for (const item of wanted) {
      try {
        const entry = await takeSnapshot(context, project, store, item, name, approved);
        taken.push(summaryOf(item, entry));
        reporter.success(`saved ${item} as ${name} (${formatSize(entry.size)})`);
      } catch (error) {
        if (!(error instanceof LamError) || context.signal?.aborted) throw error;
        failures.push({ instance: item, error });
      }
    }
    if (failures.length > 0) throw partialFailure(failures, { snapshots: taken, skipped });
    reporter.result({ snapshots: taken, skipped }, "");
  });
}

/** Reference of the image that copies volumes. */
async function helperReference(context: Context, session: Session): Promise<string> {
  const { runtime, toolbox, plan } = session;
  const images = await ensureImages(
    { runtime, gate: toolbox.gate, emit: eventPrinter(context.reporter) },
    [{ key: "helper", image: helperImage(plan.platform) }],
  );
  return images.get("helper")!;
}

async function takeSnapshot(
  context: Context,
  project: Project,
  store: SnapshotStore,
  name: string,
  snapshotName: string,
  approved: Set<string>,
): Promise<SnapshotEntry> {
  const { signal, reporter } = context;
  const scope = { profile: null, approved };
  const session = await prepareSession(context, project, { ...scope, targets: [name] });
  const instance = plannedInstance(session, name);
  const { runtime, observed, volumes, state, plan } = session;
  const { strategy } = instance.snapshot;
  const running = runningInstances(observed.services).has(name);
  if (strategy === "exec" && !running) {
    throw new LamError("LAM_E_SNAPSHOT_FAILED", `${name} is not running`, {
      hint: `start it with lamctl up ${name}; its data is saved through its own tools`,
    });
  }
  const helper = strategy === "exec" ? "" : await helperReference(context, session);
  const record = state.instances[name];
  const known = seedStatus(identityIn(session, instance), record, undefined) !== "unknown";
  const { status, failedStep } = (known && record?.seed) || {};
  const facts = {
    name: snapshotName,
    strategy,
    asset: instance.asset.name,
    manifestVersion: instance.asset.version,
    compatibility: Object.fromEntries(
      volumeNames(instance).map((volume) => [
        volume,
        volumes.get(`${name}/${volume}`)!.compatibility,
      ]),
    ),
    lamVersion: readCliVersion(),
    seed: status
      ? {
          status,
          ...(failedStep === undefined ? {} : { failedStep }),
          ...(record?.seededAt === undefined ? {} : { seededAt: record.seededAt }),
          ...(record?.seedHash === undefined ? {} : { seedHash: record.seedHash }),
        }
      : null,
  };
  const capture = (): Promise<SnapshotEntry> =>
    store.publish(name, facts, (dir) =>
      captureData({
        runtime,
        instance,
        dir,
        helper,
        volumes,
        containers: observed.services,
        mask: secretMasker(plan),
        signal,
      }),
    );
  if (strategy === "exec" || !running) return capture();

  // Files that something writes to cannot be copied consistently.
  const consumers = activeConsumers(session, [name]);
  const restarted = declared(session, consumers);
  if (consumers.length > 0) {
    reporter.notice(`also stopping ${listOf(consumers)} for a moment, because of what they use`);
    // Before anything stops: starting them again must be possible.
    await prepareSession(context, project, { ...scope, targets: [name, ...restarted] });
  }
  await stopInstances(context, project, [name, ...consumers], { kind: "snapshot" });
  let entry: SnapshotEntry | undefined;
  let problem: unknown;
  try {
    entry = await capture();
  } catch (error) {
    problem = error;
  }
  if (!signal?.aborted) {
    const again = await prepareSession(context, project, {
      ...scope,
      targets: [name, ...restarted],
    });
    await applySession(context, again, { seeds: null, continues: true }, "snapshot");
  }
  if (!entry) throw problem;
  return entry;
}

export async function restore(
  context: Context,
  given: readonly (string | undefined)[],
  { all = false, force = false }: { all?: boolean; force?: boolean },
): Promise<void> {
  const { reporter } = context;
  const { instance, name } = splitArguments(given, all);
  if (name === undefined || (!all && instance === undefined)) {
    throw usage(
      "which snapshot?",
      "run lamctl restore <instance> <name>, or lamctl restore --all <name>; lamctl snapshots lists them",
    );
  }
  await changeProject(context, async (project) => {
    const approved = new Set<string>();
    const store = new SnapshotStore(project.dir);
    const owners: string[] = [];
    for (const item of await store.instances()) {
      if (await store.find(item, name)) owners.push(item);
    }
    const isReplaced = (item: string): boolean =>
      instance === undefined ? owners.includes(item) : item === instance;
    const targets = instance === undefined ? [] : [instance];
    const session = await prepareSession(context, project, { targets, approved, isReplaced });
    const names =
      instance === undefined
        ? session.selection.instances.filter((item) => owners.includes(item))
        : [instance];
    if (names.length === 0) {
      throw new LamError("LAM_E_SNAPSHOT_NOT_FOUND", `no instance has a snapshot named ${name}`);
    }
    const skipped = instance === undefined ? owners.filter((item) => !names.includes(item)) : [];
    for (const item of skipped) reporter.notice(`skipped ${item}: it is not part of this run`);

    const opened = new Map<string, OpenedSnapshot>();
    try {
      // Everything is checked before anything is touched.
      for (const item of names) opened.set(item, await store.open(item, name));
      for (const [item, { entry }] of opened) {
        const planned = plannedInstance(session, item);
        const problem = snapshotProblem(entry, planned, session.volumes, force);
        if (problem) throw problem;
      }
      const volumes = session.observed.volumes.filter(({ key }) =>
        names.includes(instanceOfKey(key)),
      );
      const consumers = activeConsumers(session, names);
      const agreed = await confirm(
        context,
        `Replace the data of ${listOf(names)} with the snapshot ${name}?`,
        [
          ...volumes.map((volume) => `delete ${describeVolume(volume)}`),
          ...describeConsumers(session, consumers),
        ],
      );
      if (!agreed) return;
      const restored: string[] = [];
      const failures: Failure[] = [];
      for (const [item, snapshotFiles] of opened) {
        try {
          await restoreInstance(context, project, item, snapshotFiles, approved);
          restored.push(item);
          reporter.success(`restored ${item} from ${name}`);
        } catch (error) {
          if (!(error instanceof LamError) || context.signal?.aborted) throw error;
          failures.push({ instance: item, error });
        }
      }
      if (failures.length > 0) throw partialFailure(failures, { restored, skipped });
      reporter.result({ restored, skipped }, "");
    } finally {
      for (const { dispose } of opened.values()) await dispose();
    }
  });
}

/**
 * Load a snapshot into new volumes, and switch to them only when the instance works with them.
 * Until then the original volumes stay as they are (specs/04 §7).
 */
async function restoreInstance(
  context: Context,
  project: Project,
  name: string,
  { entry, dir }: OpenedSnapshot,
  approved: Set<string>,
): Promise<void> {
  const { reporter, signal } = context;
  const emit = eventPrinter(reporter);
  const scope = { profile: null, approved };
  const isReplaced = (item: string): boolean => item === name;
  const session = await prepareSession(context, project, {
    ...scope,
    targets: [name],
    isReplaced,
  });
  const { runtime, plan, toolbox, observed } = session;
  const instance = plannedInstance(session, name);
  const consumers = activeConsumers(session, [name]);
  const restarted = declared(session, consumers);
  const originals = observed.volumes.filter(({ key }) => instanceOfKey(key) === name);
  const helper = await helperReference(context, session);
  const images = await ensureImages({ runtime, gate: toolbox.gate, emit }, plannedServices(plan));
  const { state } = await stopInstances(context, project, [name, ...consumers], {
    kind: "restore",
  });

  const failed = (error: unknown): LamError => {
    reportStopped(context, restarted, [name]);
    const { message } = error as Error;
    return new LamError(
      "LAM_E_SNAPSHOT_FAILED",
      `${name} could not be restored and is stopped; its original data is unchanged: ${message}`,
      { cause: error, hint: `run lamctl up ${name} to go on with the original data` },
    );
  };
  let staged: Awaited<ReturnType<typeof stageData>>;
  try {
    staged = await stageData({
      runtime,
      plan,
      instance,
      dir,
      helper,
      images,
      current: session.volumes,
      operation: randomBytes(4).toString("hex"),
      waitTimeoutMs: toolbox.settings.waitTimeoutMs,
      mask: secretMasker(plan),
      emit,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw failed(error);
  }

  const save = stateWriter(project);
  const now = await runtime.observe(plan.project.id);
  const identity = dataIdentity(instance, now, staged);
  beginRestore(state, name, { volumes: staged, identity, entry, observed: now });
  await save(state);
  try {
    const trial = await prepareSession(context, project, {
      ...scope,
      targets: [name],
      restoring: true,
    });
    await applySession(context, trial, { seeds: null, continues: true }, "restore");
    finishRestore(trial.state, name);
    await save(trial.state);
  } catch (error) {
    // Without a runtime, as after Ctrl-C, the next command goes back to the original data.
    if (signal?.aborted) throw error;
    await undoRestore(context, project, session, name, [...staged.values()]);
    throw failed(error);
  }
  await runtime.removeVolumes(originals.map((volume) => volume.name));

  if (restarted.length === 0) return;
  const after = await prepareSession(context, project, { ...scope, targets: restarted });
  await applySession(context, after, {}, "restore");
}

async function undoRestore(
  { reporter }: Context,
  project: Project,
  { runtime, plan }: Session,
  name: string,
  staged: readonly { name: string }[],
): Promise<void> {
  const { services } = await runtime.observe(plan.project.id);
  const own = services.filter(({ key }) => instanceOfKey(key) === name);
  await runtime.stop(own.map(({ containerId }) => containerId));
  await runtime.remove(own.map(({ containerId }) => containerId));
  const inspection = await new StateStore(project.dir).inspect();
  if (inspection.status !== "ok") return;
  const { state } = inspection;
  rollBackRestores(state);
  for (const { key } of own) delete state.services[key];
  await stateWriter(project)(state);
  try {
    await runtime.removeVolumes(staged.map((volume) => volume.name));
  } catch (error) {
    reporter.warn(`could not delete the restored copy: ${(error as Error).message}`);
  }
}

export async function snapshots(
  context: Context,
  instance: string | undefined,
  { all = false }: { all?: boolean },
): Promise<void> {
  if (all && instance !== undefined) {
    throw usage("--all does not go together with an instance", "leave out one of them");
  }
  const project = await openProject(context.cwd);
  const store = new SnapshotStore(project.dir);
  const owners = await store.instances();
  if (instance !== undefined) assertKnown([instance], project, owners);
  const rows: ReturnType<typeof summaryOf>[] = [];
  for (const name of instance === undefined ? owners : [instance]) {
    rows.push(...(await store.list(name)).map((entry) => summaryOf(name, entry)));
  }
  rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  context.reporter.result(
    { snapshots: rows },
    rows.length === 0
      ? "There are no snapshots"
      : table(
          ["instance", "name", "created", "size", "strategy"],
          rows.map(({ instance: owner, name, createdAt, size, strategy }) => [
            owner,
            name,
            new Date(createdAt).toLocaleString("sv-SE"),
            formatSize(size),
            strategy,
          ]),
        ),
  );
}

function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  for (; value >= 1024 && unit < units.length - 1; unit++) value /= 1024;
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

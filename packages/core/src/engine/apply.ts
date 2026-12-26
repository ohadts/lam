import { randomBytes } from "node:crypto";
import { LamError } from "../errors/lam-error.js";
import type { NetworkGate } from "../net/gate.js";
import { type PlanChanges, serviceRecords } from "../plan/changes.js";
import type { Plan, PlannedInstance, PlannedService } from "../plan/plan.js";
import type { Action } from "../schema/asset-manifest.js";
import type { PendingOperation, StateFile } from "../schema/machine-files.js";
import { digestBytes, digestData } from "../util/digest.js";
import { fileBytes, removeGeneratedFiles, writeGeneratedFiles } from "./generated-files.js";
import { type ActionContext, describeAction, runAction } from "./hooks.js";
import { probeOnce, waitUntilReady } from "./probes.js";
import { type VolumeBinding, plannedServices, servicesByKey } from "./reconcile.js";
import type { EventSink, Observation, ObservedService, Runtime } from "./runtime.js";
import { secretMasker } from "./secrets.js";
import {
  type SeedContent,
  type SeedStatus,
  dataIdentity,
  seedRecovery,
  seedStatus,
  setSeedFields,
} from "./seed.js";
import { dependencyLevels, instanceOfKey, stopServices } from "./stop.js";

const LOG_LINES = 30;
/** Attempts for a service that ran before, until it is restarted once. */
const ATTEMPTS_BEFORE_RESTART = 5;

export interface ApplyInput {
  runtime: Runtime;
  gate: NetworkGate;
  plan: Plan;
  changes: PlanChanges;
  observed: Observation;
  volumes: ReadonlyMap<string, VolumeBinding>;
  /** Updated in place, and saved after every step that must survive an interruption. */
  state: StateFile;
  save: (state: StateFile) => Promise<void>;
  kind: PendingOperation["kind"];
  /** Limit for the readiness of each service. */
  waitTimeoutMs: number;
  /** Ports to remember. */
  ports: Readonly<Record<string, number>>;
  /** This run finishes an operation that `state` already lists as pending. */
  continues?: boolean;
  /** Left out by operations that must not change data. */
  seeds?: SeedOptions;
  /**
   * Write the files of the application. Runs last, before the operation counts as complete, and
   * also when no container changes. It may record in the state what it wrote, and returns whether
   * it did.
   */
  writeOutputs?: () => Promise<boolean>;
  emit: EventSink;
  signal?: AbortSignal | undefined;
}

export interface SeedOptions {
  /** Result of `readSeeds` for the plan. */
  contents: ReadonlyMap<string, SeedContent>;
  /** `auto` seeds new data, `skip` leaves that for a later run, `force` also seeds other data. */
  mode: "auto" | "skip" | "force";
  /** Instances that `force` applies to. */
  forced?: ReadonlySet<string>;
}

/** Download the locked images that are not here yet, and return what containers use. */
export async function ensureImages(
  {
    runtime,
    gate,
    emit,
  }: Pick<ApplyInput, "gate" | "emit"> & {
    runtime: Pick<Runtime, "images">;
  },
  services: readonly { key: string; image: Pick<PlannedService["image"], "ref" | "digest"> }[],
): Promise<Map<string, string>> {
  const pending = new Map<string, Promise<string>>();
  const ensure = async ({
    ref,
    digest,
  }: Pick<PlannedService["image"], "ref" | "digest">): Promise<string> => {
    let found = await runtime.images.locate(ref, digest);
    if (found.status === "missing") {
      await gate.request(
        `pull the image ${ref}`,
        async ({ signal, progress }) => {
          emit({ type: "image.pull", image: ref });
          const onProgress = (text: string): void => {
            progress();
            emit({ type: "image.progress", image: ref, text });
          };
          await runtime.images.pull(ref, digest, onProgress, signal);
        },
        ref,
      );
      found = await runtime.images.locate(ref, digest);
    }
    if (found.status === "present") return found.reference;
    throw new LamError(
      "LAM_E_FETCH_FAILED",
      `the image ${ref} is still missing after its download`,
    );
  };
  const references = await Promise.all(
    services.map(async ({ key, image }) => {
      const id = `${image.ref}@${image.digest}`;
      if (!pending.has(id)) pending.set(id, ensure(image));
      return [key, await pending.get(id)!] as const;
    }),
  );
  return new Map(references);
}

/** Identifies the current run of all containers of an instance. */
function generationOf(containers: readonly ObservedService[]): string {
  return digestData(containers.map(({ containerId, startedAt }) => [containerId, startedAt]));
}

const actionsOf = (steps: PlannedInstance["hooks"]["postStart"]): Action[] =>
  steps.map(({ value }) => value as Action);

/** What has to happen for the seed of each instance, judged before anything changes. */
function seedStatuses({ plan, observed, volumes, changes, state, seeds }: ApplyInput) {
  const replaced = new Set(
    changes.services.flatMap(({ service, action }) =>
      action === "create" || action === "recreate" ? [service] : [],
    ),
  );
  const statuses = new Map<string, SeedStatus>();
  for (const instance of plan.instances) {
    if (!instance.seed) continue;
    const content = seeds?.contents.get(instance.name);
    const identity = dataIdentity(instance, observed, volumes, replaced);
    const hash = content && "hash" in content ? content.hash : undefined;
    statuses.set(instance.name, seedStatus(identity, state.instances[instance.name], hash));
  }
  return statuses;
}

/** Instances to seed in this run. Fails early when their files cannot be used. */
function instancesToSeed(
  { seeds }: ApplyInput,
  statuses: ReadonlyMap<string, SeedStatus>,
): Set<string> {
  const chosen = new Set<string>();
  for (const [name, status] of statuses) {
    const forced = seeds?.mode === "force" && (seeds.forced?.has(name) ?? false);
    const due = seeds !== undefined && seeds.mode !== "skip" && status === "pending";
    if (!forced && !due) continue;
    const content = seeds?.contents.get(name);
    if (content && "problem" in content) throw content.problem;
    chosen.add(name);
  }
  return chosen;
}

function reportSeeds(
  { seeds, emit }: ApplyInput,
  statuses: ReadonlyMap<string, SeedStatus>,
  seeding: ReadonlySet<string>,
): void {
  if (!seeds) return;
  for (const [name, status] of statuses) {
    if (seeding.has(name)) continue;
    if (status === "changed") {
      const text = `the seed of ${name} changed since its data was created; the data stays as it is. Run lamctl reset ${name} to use the new seed`;
      emit({ type: "notice", text });
    }
    if (status === "pending") {
      emit({ type: "notice", text: `${name} is not seeded yet; the next lamctl up does it` });
    }
    if (status === "unknown") {
      emit({
        type: "warning",
        text: `${name} has data, but it is not known whether its seed ran, so it is left alone. If the data is fine, run lamctl seed ${name} --mark-seeded; otherwise run lamctl seed ${name} --force or lamctl reset ${name}`,
      });
    }
  }
}

/** Whether every container runs, is ready and has finished its hooks, so there is nothing to do. */
async function isSettled(input: ApplyInput): Promise<boolean> {
  const { runtime, plan, changes, observed, state, signal } = input;
  if (state.pendingOperation || changes.services.some(({ action }) => action !== "unchanged")) {
    return false;
  }
  const containers = servicesByKey(observed);
  const finished = plan.instances.every((instance) => {
    const steps = instance.hooks.postStart.length;
    const record = state.instances[instance.name]?.postStart;
    const own = instance.services.map(({ key }) => containers.get(key)!);
    return steps === 0 || (record?.generation === generationOf(own) && record.completed === steps);
  });
  const recorded = plannedServices(plan).every(
    ({ key, fingerprint }) => state.services[key]?.fingerprint === fingerprint,
  );
  if (!finished || !recorded) return false;
  const ready = await Promise.all(
    plannedServices(plan).map((service) =>
      probeOnce({
        runtime,
        service,
        container: containers.get(service.key)!,
        bindAddress: plan.bindAddress,
        signal,
      }),
    ),
  );
  return !ready.includes(false);
}

/**
 * Bring the containers in line with the plan (specs/01 §10). Returns whether anything changed.
 * Everything that works stays up when something else fails, and the next run continues from there.
 */
export async function applyPlan(input: ApplyInput): Promise<{ changed: boolean }> {
  const { runtime, plan, changes, observed, state, save, emit, signal } = input;
  const statuses = seedStatuses(input);
  const seeding = instancesToSeed(input, statuses);
  reportSeeds(input, statuses, seeding);
  const seedPending =
    seeding.size > 0 || (input.seeds && [...statuses.values()].includes("incomplete"));
  if (!seedPending && (await isSettled(input))) {
    if (await input.writeOutputs?.()) await save(state);
    return { changed: false };
  }

  const services = new Map(plannedServices(plan).map((service) => [service.key, service]));
  const action = new Map(changes.services.map((change) => [change.service, change.action]));
  const keysWith = (...wanted: string[]): string[] =>
    [...action].filter(([, value]) => wanted.includes(value)).map(([key]) => key);
  const created = keysWith("create", "recreate");
  const images = await ensureImages(
    input,
    created.map((key) => services.get(key)!),
  );
  signal?.throwIfAborted();

  if (state.pendingOperation && !input.continues) {
    const { kind } = state.pendingOperation;
    const text = ["reset", "restore", "snapshot"].includes(kind)
      ? `the previous lamctl ${kind} did not finish; continuing with the data that is there`
      : "the previous operation did not finish; continuing from there";
    emit({ type: "warning", text });
  }
  const operation: PendingOperation = {
    id: randomBytes(6).toString("hex"),
    kind: input.kind,
    startedAt: new Date().toISOString(),
    targets: plan.instances.map(({ name }) => name),
    checkpoints: [],
    needsConfirmation: false,
  };
  state.pendingOperation = operation;
  state.ports = { ...state.ports, ...input.ports };
  await save(state);
  const checkpoint = async (step: string, status: "started" | "done" | "failed") => {
    operation.checkpoints = operation.checkpoints.filter((item) => item.step !== step);
    operation.checkpoints.push({ step, status, at: new Date().toISOString() });
    await save(state);
  };

  // Everything that goes away stops first: it may hold a port that something new needs.
  const mask = secretMasker(plan);
  const obsolete = keysWith("remove");
  const stopping = [...obsolete, ...keysWith("recreate")];
  if (stopping.length > 0) {
    const containers = servicesByKey(observed);
    await checkpoint("stop", "started");
    try {
      await stopServices({
        runtime,
        projectDir: plan.project.dir,
        bindAddress: plan.bindAddress,
        targets: stopping.map((key) => containers.get(key)!),
        all: observed.services,
        state,
        mask,
        emit,
        signal,
      });
    } catch (error) {
      await checkpoint("stop", "failed");
      throw error;
    }
    await checkpoint("stop", "done");
  }
  await removeGeneratedFiles(plan.project.dir, obsolete);
  await writeGeneratedFiles(plan, new Set(created));
  await runtime.prepare(plan, { volumes: input.volumes, images });
  for (const [key, { name, compatibility }] of input.volumes) {
    state.volumes[key] = { ...state.volumes[key], name, compatibility };
  }
  // From here on it is known that this data is new, also after an interruption.
  const isNew = [...input.volumes.values()].some(({ exists }) => !exists);
  const present = isNew ? await runtime.observe(plan.project.id) : observed;
  for (const instance of plan.instances) {
    if (statuses.get(instance.name) !== "pending") continue;
    const identity = dataIdentity(instance, present, input.volumes, new Set(created));
    if (Object.values(identity).includes(undefined)) continue;
    setSeedFields(state, instance.name, { seed: { status: "pending", volumes: identity } });
  }
  recordApplied(state, plan, new Set(created), servicesByKey(observed));

  const failures = new Map<string, LamError>();
  const failed = (key: string): string | undefined =>
    failures.has(key)
      ? key
      : services.get(key)?.dependsOn.find((dependency) => failed(dependency) !== undefined);
  const graph = new Map([...services].map(([key, { dependsOn }]) => [key, dependsOn] as const));
  let current = servicesByKey(observed);
  const refresh = async (): Promise<void> => {
    current = servicesByKey(await runtime.observe(plan.project.id));
  };
  const remaining = new Set(plan.instances.map(({ name }) => name));

  const levels = dependencyLevels(graph);
  const depth = new Map(levels.flatMap((keys, index) => keys.map((key) => [key, index] as const)));
  for (const [index, level] of levels.entries()) {
    signal?.throwIfAborted();
    const open = level.filter((key) => {
      const by = failed(key);
      if (by !== undefined && by !== key) emit({ type: "service.blocked", service: key, by });
      return by === undefined;
    });
    const creating = open.filter((key) => created.includes(key));
    const starting = open.filter((key) => action.get(key) === "start");
    for (const key of [...creating, ...starting]) await checkpoint(key, "started");
    for (const key of creating) emit({ type: "service.create", service: key });
    for (const key of starting) emit({ type: "service.start", service: key });
    await startContainers(runtime, plan, creating, starting, current, failures);
    if (creating.length + starting.length > 0) await refresh();

    await Promise.all(
      open
        .filter((key) => !failures.has(key))
        .map(async (key) => {
          const isNew = creating.includes(key);
          const problem = await bringUp(input, services.get(key)!, isNew, mask);
          if (problem) failures.set(key, problem);
          if (problem ?? (isNew || starting.includes(key))) {
            await checkpoint(key, problem ? "failed" : "done");
          }
        }),
    );
    // Hooks of an instance run once all of its services are ready.
    await refresh();
    for (const instance of plan.instances) {
      const keys = instance.services.map(({ key }) => key);
      const reached = keys.every((key) => depth.get(key)! <= index);
      if (!remaining.has(instance.name) || !reached) continue;
      remaining.delete(instance.name);
      if (keys.some((key) => failed(key) !== undefined)) continue;
      const problem = await runPostStart(input, instance, current, mask, () => save(state));
      if (problem) {
        failures.set(keys.at(-1)!, problem);
        await checkpoint(`${instance.name} postStart`, "failed");
        continue;
      }
      const seedProblem = await seedInstance(input, instance, {
        status: statuses.get(instance.name),
        seeding: seeding.has(instance.name),
        containers: current,
        mask,
      });
      if (seedProblem) {
        failures.set(keys.at(-1)!, seedProblem);
        await checkpoint(`${instance.name} seed`, "failed");
      }
    }
  }

  for (const [key, container] of current) {
    const record = state.services[key];
    if (record) record.containerId = container.containerId;
  }
  if (failures.size > 0) {
    await save(state);
    const [first, ...others] = [...failures.values()];
    if (others.length === 0) throw first!;
    throw new LamError(first!.code, [first!, ...others].map((item) => item.message).join("\n"), {
      hint: first!.hint,
    });
  }
  signal?.throwIfAborted();
  await input.writeOutputs?.();
  state.pendingOperation = null;
  state.lastApplied = { planHash: plan.hash, at: new Date().toISOString() };
  await save(state);
  return { changed: true };
}

/** Start the containers of a level together; when that fails, one by one to find the culprit. */
async function startContainers(
  runtime: Runtime,
  plan: Plan,
  creating: readonly string[],
  starting: readonly string[],
  current: ReadonlyMap<string, ObservedService>,
  failures: Map<string, LamError>,
): Promise<void> {
  const attempt = async (
    keys: readonly string[],
    run: (keys: readonly string[]) => Promise<void>,
  ) => {
    if (keys.length === 0) return;
    try {
      await run(keys);
    } catch (error) {
      if (!(error instanceof LamError) || error.exitCode === 130) throw error;
      if (keys.length === 1) failures.set(keys[0]!, error);
      else for (const key of keys) await attempt([key], run);
    }
  };
  await attempt(creating, (keys) => runtime.create(plan, keys));
  await attempt(starting, (keys) =>
    runtime.start(keys.map((key) => current.get(key)!.containerId)),
  );
}

/** Wait for a service. One that existed before gets a single restart when it is not well. */
async function bringUp(
  input: ApplyInput,
  service: PlannedService,
  isNew: boolean,
  mask: (text: string) => string,
): Promise<LamError | undefined> {
  const { runtime, plan, emit, signal, waitTimeoutMs } = input;
  const { key } = service;
  const started = performance.now();
  const observe = async (): Promise<ObservedService | undefined> =>
    servicesByKey(await runtime.observe(plan.project.id)).get(key);
  for (let restarted = isNew; ; restarted = true) {
    const container = await observe();
    if (!container) {
      return new LamError("LAM_E_SERVICE_FAILED", `${key}: its container disappeared`);
    }
    const result = await waitUntilReady({
      runtime,
      service,
      container,
      bindAddress: plan.bindAddress,
      signal,
      timeoutMs: waitTimeoutMs,
      ...(restarted ? {} : { attempts: ATTEMPTS_BEFORE_RESTART }),
      isRunning: async () => (await observe())?.status === "running",
    });
    if (result === "ready") {
      emit({ type: "service.ready", service: key, elapsedMs: performance.now() - started });
      return undefined;
    }
    if (!restarted) {
      const reason = result === "exited" ? "it exited" : "it is not ready";
      emit({ type: "service.restart", service: key, reason });
      if (result === "timeout") await runtime.stop([container.containerId]);
      await runtime.start([container.containerId]);
      continue;
    }
    const lines: string[] = [];
    for await (const { line } of runtime.logs([container], { tail: LOG_LINES })) lines.push(line);
    const what =
      result === "exited"
        ? `its container exited with code ${(await observe())?.exitCode ?? "unknown"}`
        : `it was not ready after ${Math.round((performance.now() - started) / 1000)}s`;
    const tail = lines.length > 0 ? `\n${lines.map((line) => `  | ${line}`).join("\n")}` : "";
    return new LamError(
      result === "exited" ? "LAM_E_SERVICE_FAILED" : "LAM_E_HEALTH_TIMEOUT",
      mask(`${key}: ${what}${tail}`),
      { hint: `run lamctl logs ${key} for more, or lamctl up again to retry` },
    );
  }
}

/** Run the postStart steps that have not succeeded since the containers last started. */
async function runPostStart(
  { runtime, plan, state, emit, signal }: ApplyInput,
  instance: PlannedInstance,
  containers: ReadonlyMap<string, ObservedService>,
  mask: (text: string) => string,
  save: () => Promise<void>,
): Promise<LamError | undefined> {
  const { name, services, hooks } = instance;
  const steps = actionsOf(hooks.postStart);
  if (steps.length === 0) return undefined;
  const generation = generationOf(services.map(({ key }) => containers.get(key)!));
  const record = (state.instances[name] ??= {});
  if (record.postStart?.generation !== generation) record.postStart = { generation, completed: 0 };
  for (const [index, step] of steps.entries()) {
    if (index < record.postStart.completed) continue;
    const label = describeAction(step, index);
    emit({ type: "hook.run", instance: name, step: label });
    try {
      await runAction(
        step,
        actionContext({ runtime, plan, signal }, name, services, containers, mask),
      );
    } catch (error) {
      signal?.throwIfAborted();
      return new LamError(
        "LAM_E_HOOK_FAILED",
        `${name}: postStart ${label} failed: ${mask((error as Error).message)}`,
        { cause: error },
      );
    }
    record.postStart = { generation, completed: index + 1 };
    await save();
  }
  return undefined;
}

/** Run the seed steps. A step that fails is never repeated by itself (specs/04 §7). */
async function seedInstance(
  { runtime, plan, state, save, volumes, seeds, emit, signal }: ApplyInput,
  instance: PlannedInstance,
  {
    status,
    seeding,
    containers,
    mask,
  }: {
    status: SeedStatus | undefined;
    seeding: boolean;
    containers: ReadonlyMap<string, ObservedService>;
    mask: (text: string) => string;
  },
): Promise<LamError | undefined> {
  const { name, services } = instance;
  if (!instance.seed || !seeds) return undefined;
  if (!seeding) {
    if (status !== "incomplete") return undefined;
    const step = state.instances[name]?.seed?.failedStep ?? "a step";
    return new LamError(
      "LAM_E_SEED_INCOMPLETE",
      `${name}: its seed stopped at ${step} earlier, so its data may be incomplete`,
      { hint: seedRecovery(name) },
    );
  }
  const identity = dataIdentity(instance, await runtime.observe(plan.project.id), volumes);
  const content = seeds.contents.get(name) as { hash: string };
  emit({ type: "seed.start", instance: name });
  for (const [index, step] of actionsOf(instance.seed.steps).entries()) {
    const label = describeAction(step, index);
    // Written first: if lamctl ends here, nobody knows how much of the step was done.
    setSeedFields(state, name, {
      seed: { status: "incomplete", failedStep: label, volumes: identity },
      seedHash: content.hash,
    });
    await save(state);
    emit({ type: "hook.run", instance: name, step: label });
    try {
      await runAction(
        step,
        actionContext({ runtime, plan, signal }, name, services, containers, mask),
      );
    } catch (error) {
      signal?.throwIfAborted();
      return new LamError(
        "LAM_E_SEED_FAILED",
        `${name}: seed ${label} failed: ${mask((error as Error).message)}`,
        { cause: error, hint: `correct the seed, then ${seedRecovery(name)}` },
      );
    }
  }
  setSeedFields(state, name, {
    seed: { status: "complete", volumes: identity },
    seededAt: new Date().toISOString(),
    seedHash: content.hash,
  });
  await save(state);
  return undefined;
}

/** What an action of an instance can use. */
function actionContext(
  { runtime, plan, signal }: Pick<ApplyInput, "runtime" | "plan" | "signal">,
  name: string,
  services: readonly PlannedService[],
  containers: ReadonlyMap<string, ObservedService>,
  mask: (text: string) => string,
): ActionContext {
  return {
    runtime,
    instance: name,
    projectDir: plan.project.dir,
    bindAddress: plan.bindAddress,
    container: (service) => containers.get(`${name}/${service}`),
    containerPort: (service, port) =>
      services
        .find(({ key }) => key === `${name}/${service}`)
        ?.ports.find((item) => item.name === port)?.container,
    mask,
    signal,
  };
}

/** Remember what is needed to explain changes and to stop the services later. */
function recordApplied(
  state: StateFile,
  plan: Plan,
  created: ReadonlySet<string>,
  running: ReadonlyMap<string, ObservedService>,
): void {
  const records = serviceRecords(plan);
  for (const [key, record] of Object.entries(records)) {
    // Install leaves changed neighbours alone. Then the old record still describes them.
    if (!created.has(key) && running.get(key)?.fingerprint !== record.fingerprint) continue;
    state.services[key] = { ...state.services[key], ...record };
  }
  for (const { name, hooks, services, managedBy } of plan.instances) {
    if (managedBy !== undefined) state.instances[name] = { ...state.instances[name], managedBy };
    else delete state.instances[name]?.managedBy;
    // Containers that keep running also keep the steps they were created with.
    const known = state.instances[name]?.preStop !== undefined;
    if (known && !services.some(({ key }) => created.has(key))) continue;
    state.instances[name] = {
      ...state.instances[name],
      preStop: actionsOf(hooks.preStop),
      containerPorts: Object.fromEntries(
        services.flatMap(({ key, ports }) =>
          ports.map((port) => [`${key.slice(name.length + 1)}.${port.name}`, port.container]),
        ),
      ),
    };
  }
  const files = plannedServices(plan).flatMap(({ files: mounts }) =>
    mounts.flatMap(({ entries }) =>
      entries.map((entry) => [entry.path, { digest: digestBytes(fileBytes(entry)) }] as const),
    ),
  );
  const planned = new Set(plan.instances.map(({ name }) => name));
  const others = Object.entries(state.generatedFiles).filter(([path]) => {
    const instance = path.split("/")[1]!;
    return (
      !planned.has(instance) &&
      Object.keys(state.services).some((key) => instanceOfKey(key) === instance)
    );
  });
  state.generatedFiles = Object.fromEntries([...others, ...files]);
}

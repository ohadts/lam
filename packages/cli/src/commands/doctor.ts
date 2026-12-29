import {
  HELPER_IMAGE,
  LamError,
  type LamErrorCode,
  type LockResult,
  type Observation,
  type RuntimeInfo,
  StateStore,
  checkPins,
  describeShortage,
  expectedMemory,
  findDamagedFiles,
  inspectProjectLock,
  instanceOfKey,
  licenseError,
  memoryShortages,
  missingLicenses,
  verifyLock,
  EXIT,
  ERROR_CODES,
  emulatedImages,
  variantFor,
} from "@lam/core";
import {
  type Context,
  type Project,
  type Toolbox,
  createToolbox,
  findProjectDir,
  readLock,
  readProject,
} from "../context.js";
import { inspectProject, prepareSession } from "../session.js";
import { selectAll } from "./install.js";
import { bytes } from "./offline.js";

interface Check {
  id: string;
  status: "pass" | "warn" | "fail";
  message: string;
  /** What fixes it. */
  hint: string | null;
  /** The error a command would stop with. Only for failed checks. */
  code: LamErrorCode | null;
}

const LOW_DISK = 5 * 1024 ** 3;
/** Azure rejects signatures of a clock that is some minutes off. */
const MAX_SKEW_MS = 60_000;

/** Look for everything that can keep `lamctl up` from working. Changes nothing (ADR-161). */
export async function doctor(context: Context): Promise<number> {
  const checks: Check[] = [];
  const pass = (id: string, message: string): void => {
    checks.push({ id, status: "pass", message, hint: null, code: null });
  };
  const warn = (id: string, message: string, hint: string): void => {
    checks.push({ id, status: "warn", message, hint, code: null });
  };
  const fail = (id: string, error: unknown): void => {
    if (!(error instanceof LamError)) throw error;
    const { code, message, hint } = error;
    checks.push({ id, status: "fail", message, hint, code });
  };
  const report = { pass, warn, fail };

  const project = await openIfValid(context, report);
  const toolbox = await createToolbox(context, project);
  let info: RuntimeInfo | undefined;
  try {
    info = await toolbox.runtime.detect();
    pass("runtime", `Docker ${info.version} runs containers for ${info.platform}`);
    const skew = Math.round((info.clockSkewMs ?? 0) / 1000);
    if (Math.abs(skew) * 1000 > MAX_SKEW_MS) {
      const direction = skew > 0 ? "ahead" : "behind";
      warn(
        "clock",
        `the clock of Docker is ${Math.abs(skew)} s ${direction}; signed requests may be rejected`,
        "restart Docker, and check the time settings of this computer",
      );
    } else pass("clock", "Docker and this computer agree about the time");
  } catch (error) {
    fail("runtime", error);
  }
  await checkDisk(context, project?.dir ?? context.cwd, report);
  if (project) await checkProject(context, project, toolbox, info, report);

  const failed = checks.filter(({ status }) => status === "fail");
  const { reporter } = context;
  reporter.result(
    { ok: failed.length === 0, offline: toolbox.settings.offline, checks },
    checks
      .map(({ id, status, message, hint }) => {
        const [first, ...rest] = message.split("\n");
        const lines = [
          `${reporter.mark(status)} ${id}: ${first}`,
          ...rest.map((line) => `  ${line}`),
        ];
        if (hint !== null) lines.push(`  hint: ${hint}`);
        return lines.join("\n");
      })
      .join("\n"),
  );
  const code = failed[0]?.code;
  return code ? ERROR_CODES[code].exitCode : EXIT.ok;
}

interface Report {
  pass: (id: string, message: string) => void;
  warn: (id: string, message: string, hint: string) => void;
  fail: (id: string, error: unknown) => void;
}

async function openIfValid(context: Context, { pass, fail }: Report): Promise<Project | undefined> {
  const dir = await findProjectDir(context.cwd);
  if (dir === undefined) {
    context.reporter.notice("there is no lam.yaml here, so only this computer is checked");
    return undefined;
  }
  try {
    const project = await readProject(dir);
    pass("project", `${project.doc.path} is valid`);
    return project;
  } catch (error) {
    fail("project", error);
    return undefined;
  }
}

async function checkDisk(
  { services }: Context,
  dir: string,
  { pass, warn }: Report,
): Promise<void> {
  const free = await services.freeSpace(dir);
  if (free >= LOW_DISK) return pass("disk", `${bytes(free)} are free`);
  warn("disk", `only ${bytes(free)} are free`, "free some space; lamctl cache prune may help");
}

async function checkProject(
  context: Context,
  project: Project,
  toolbox: Toolbox,
  info: RuntimeInfo | undefined,
  report: Report,
): Promise<void> {
  const { pass, warn, fail } = report;
  const process = await inspectProjectLock(project.dir);
  const owner = "pid" in process ? ` (pid ${process.pid})` : "";
  if (process.status === "stale") {
    warn(
      "process-lock",
      `a lamctl process${owner} ended without removing .lam/lock.pid`,
      "run lamctl up, which replaces it",
    );
  } else if (process.status === "held") {
    warn("process-lock", `another lamctl process${owner} is working on the project`, "wait for it");
  } else pass("process-lock", "no other lamctl process is working on the project");

  const { status } = await new StateStore(project.dir).inspect();
  if (status === "corrupt" || status === "unsupported") {
    warn(
      "state",
      `.lam/state.json ${status === "corrupt" ? "is damaged" : "was written by a newer lamctl"}`,
      "run lamctl up, which moves it aside and finds the containers and data again",
    );
  } else pass("state", ".lam/state.json is usable");

  // Nothing here may use the network, whatever the settings are.
  const local = await createToolbox(context, project, { forceOffline: true });
  let locked: LockResult;
  try {
    locked = await verifyLock({
      doc: project.doc,
      project: project.model,
      previous: await readLock(project.dir),
      resolver: local.resolver,
      platform: info?.platform ?? context.services.platform,
    });
    pass("lock", "lam.lock matches lam.yaml");
  } catch (error) {
    if (!(error instanceof LamError)) throw error;
    const { code, message } = error;
    const isMissing = code === "LAM_E_OFFLINE_REQUIRED";
    const hint =
      isMissing || code === "LAM_E_LOCK_MISMATCH"
        ? `run ${isMissing ? "lamctl pull while online" : "lamctl install"}`
        : error.hint;
    return fail("lock", new LamError(code, message, { hint }));
  }

  const names = selectAll(locked.project, locked.instances, []);
  const missing = missingLicenses(locked.instances, names, toolbox.acceptedEulas, context.env);
  if (missing.length > 0) fail("licenses", licenseError(missing));
  else pass("licenses", "every license was accepted");
  if (!info) return;

  checkMemory(locked, names, info, report);
  const emulated = emulatedImages(locked.lock, names, info.platform);
  if (emulated.length > 0) {
    warn(
      "emulation",
      `no variant for ${info.platform}, so Docker emulates: ${emulated.join(", ")}`,
      "nothing to do, but expect a slower start; on a Mac, use Rosetta in the settings of Docker Desktop",
    );
  }
  await checkImages(toolbox, locked, names, info, report);
  const { observed } = await inspectProject(context, project, toolbox.runtime, { preview: true });
  const pinsWork = await checkPorts(context, toolbox, locked, names, observed, report);
  try {
    const { plan } = await prepareSession(context, project, { preview: true });
    const existing = new Set(observed.services.map(({ key }) => key));
    const damaged = [...(await findDamagedFiles(plan))].filter((key) => existing.has(key));
    if (damaged.length > 0) {
      const text = `generated files of ${damaged.join(", ")} are missing or changed`;
      warn("generated-files", text, "run lamctl up, which writes them again");
    } else pass("generated-files", "generated files are complete");
    pass("plan", "lamctl up can start the project");
  } catch (error) {
    const known = error instanceof LamError && error.code === "LAM_E_PORT_IN_USE" && !pinsWork;
    if (!known) fail("plan", error);
  }
}

function checkMemory(
  { instances }: LockResult,
  names: readonly string[],
  { memoryBytes }: RuntimeInfo,
  { pass, warn }: Report,
): void {
  const expected = expectedMemory(instances, names);
  const shortages = memoryShortages(instances, names, memoryBytes).map(describeShortage);
  if (memoryBytes > 0 && expected > memoryBytes) {
    shortages.push(
      `the project is expected to use ${bytes(expected)} of memory, but Docker has ${bytes(memoryBytes)}`,
    );
  }
  if (shortages.length === 0) return pass("memory", "Docker has enough memory");
  const hint = "give Docker more memory in its settings, or start fewer instances with a profile";
  warn("memory", shortages.join("\n"), hint);
}

async function checkImages(
  { runtime, settings }: Toolbox,
  { lock }: LockResult,
  names: readonly string[],
  { platform }: RuntimeInfo,
  { pass, warn, fail }: Report,
): Promise<void> {
  const wanted = new Map<string, string>();
  for (const name of names) {
    for (const { ref, digests } of Object.values(lock.assets[name]!.images)) {
      wanted.set(variantFor(digests, platform)!.digest, ref);
    }
  }
  const helper = HELPER_IMAGE.digests[platform];
  if (helper !== undefined) wanted.set(helper, HELPER_IMAGE.ref);
  try {
    const found = await Promise.all(
      [...wanted].map(async ([digest, ref]) => ({
        ref,
        digest,
        missing: (await runtime.images.locate(ref, digest)).status === "missing",
      })),
    );
    const missing = found.filter((image) => image.missing);
    const required = missing.filter(({ digest }) => digest !== helper);
    const text = `not available locally: ${missing.map(({ ref }) => ref).join(", ")}`;
    const hint = "run lamctl pull while online";
    if (missing.length === 0) pass("images", `all ${wanted.size} images are available locally`);
    else if (settings.offline && required.length > 0) {
      fail("images", new LamError("LAM_E_OFFLINE_REQUIRED", text, { hint }));
    } else warn("images", text, hint);
  } catch (error) {
    fail("images", error);
  }
}

/** Pinned ports, by the rules `lamctl up` uses. Returns whether all of them can be used. */
async function checkPorts(
  { services }: Context,
  { settings }: Toolbox,
  { instances, project }: LockResult,
  names: readonly string[],
  observed: Observation,
  { pass, fail }: Report,
): Promise<boolean> {
  const requests = names.flatMap((instance) =>
    Object.values(instances.get(instance)!.asset.manifest.spec.services).flatMap((service) =>
      service.ports.map((port) => ({
        instance,
        port,
        pin: project.assets[instance]!.ports[port.name],
      })),
    ),
  );
  const held = observed.services
    .filter(({ key, status }) => status === "running" && names.includes(instanceOfKey(key)))
    .flatMap(({ ports }) => ports.map(({ host }) => host));
  const { problems } = await checkPins({
    requests,
    allocated: {},
    address: settings.bindAddress,
    probe: services.probe,
    held: new Set(held),
  });
  const excluded = await services.probe.excludedRanges();
  const reserved = requests.filter(
    ({ pin }) => pin !== undefined && excluded.some(([from, to]) => pin >= from && pin <= to),
  );
  if (reserved.length > 0) {
    const list = reserved.map(({ instance, pin }) => `${pin} for ${instance}`).join(", ");
    const text = `Windows reserves these pinned ports: ${list}`;
    const hint =
      "pin other ports in lam.yaml; netsh int ipv4 show excludedportrange tcp lists them";
    fail("reserved-ports", new LamError("LAM_E_PORT_IN_USE", text, { hint }));
  } else pass("reserved-ports", "the operating system reserves none of the pinned ports");
  if (problems.length > 0) {
    const text = problems.map(({ message }) => message).join("\n");
    fail("ports", new LamError("LAM_E_PORT_IN_USE", text, { hint: problems[0]!.hint }));
  } else pass("ports", "every pinned port is free or in use by its instance");
  return problems.length === 0;
}

import {
  type EditOperation,
  LamError,
  type LamErrorCode,
  type LockResult,
  type ParameterDefinition,
  type ResolvedAsset,
  StateStore,
  type YamlFile,
  cacheAssets,
  closest,
  createPlan,
  editProjectFile,
  ensureImages,
  instanceOfKey,
  lockProject,
  parseProjectFile,
  readTextIfExists,
  renderLock,
  selectInstances,
  verifyLock,
  withProjectLock,
  writeFileAtomic,
} from "@lam/core";
import {
  type Context,
  type Project,
  type Toolbox,
  createToolbox,
  lamYamlPath,
  lockPath,
  openProject,
  previewState,
  readLock,
  readProject,
  recoverState,
  requireValid,
  toProjectRef,
} from "../context.js";

import { type Session, inspectProject, prepareSession } from "../session.js";
import { applySession, eventPrinter, stopInstances } from "./lifecycle.js";
import { refreshEnvFiles } from "./env.js";

export interface InstallOptions {
  as?: string;
  with?: string[];
  port?: string[];
  frozenLockfile?: boolean;
  /** False with `--no-up`. */
  up?: boolean;
}

function usage(message: string, hint?: string): LamError {
  return new LamError("LAM_E_USAGE", message, hint === undefined ? {} : { hint });
}

export async function install(
  context: Context,
  refs: readonly string[],
  options: InstallOptions,
): Promise<void> {
  const edits = options.as !== undefined || Boolean(options.with) || Boolean(options.port);
  if (options.frozenLockfile) {
    if (refs.length > 0 || edits) {
      throw usage("--frozen-lockfile cannot be combined with references, --as, --with or --port");
    }
    return installFrozen(context);
  }
  if (edits && refs.length !== 1) {
    throw usage("--as, --with and --port need exactly one reference");
  }
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    // Read again: another command may have changed the file before the lock was ours.
    const project = await readProject(dir);
    const toolbox = await createToolbox(context, project);
    const added: string[] = [];
    let { doc } = project;
    for (const typed of refs) {
      const ref = await toProjectRef(typed, context.cwd, dir);
      const asset = await toolbox.resolver.resolve(ref);
      const name = options.as ?? defaultName(asset);
      const operation: EditOperation = {
        op: "add-instance",
        name,
        spec: {
          use: ref,
          ...(options.with ? { with: parseParameters(options.with, asset) } : {}),
          ...(options.port ? { ports: parsePorts(options.port) } : {}),
        },
      };
      doc = editProjectFile(doc, [operation]);
      added.push(name);
    }
    const edited = { dir, ...requireValid(parseProjectFile(doc.text, doc.path)) };
    const { reporter } = context;
    const { platform } = await toolbox.runtime.detect();
    const result = await lock(context, edited, toolbox, platform);
    await checkPlans(context, edited, result, toolbox, platform, added);
    await fetchImages(context, edited, result, toolbox, platform, added);
    await cacheAssets(toolbox.cache, result.instances);
    const changed = await saveProject(project, edited.doc, renderLock(result.lock));

    const state = await recoverState(context, edited);
    await new StateStore(dir).write(state);
    const started = options.up !== false && (await startAdded(context, dir, added));
    for (const name of added) {
      const { ref, manifest } = result.lock.assets[name]!;
      reporter.success(`added ${name} (${ref}, manifest ${manifest.version})`);
    }
    if (added.length === 0) {
      reporter.success(changed ? "lam.lock is updated" : "everything is up to date");
    }
    reporter.result(
      {
        added,
        started,
        lockChanged: changed,
        instances: Object.keys(result.lock.assets),
        notices: result.notices,
      },
      "",
    );
  });
}

async function installFrozen(context: Context): Promise<void> {
  const project = await openProject(context.cwd);
  const toolbox = await createToolbox(context, project);
  const { platform } = await toolbox.runtime.detect();
  const { instances, lock: verified } = await verifyLock({
    doc: project.doc,
    project: project.model,
    previous: await readLock(project.dir),
    resolver: toolbox.resolver,
    platform,
  });
  await cacheAssets(toolbox.cache, instances);
  const result = { instances, lock: verified };
  await fetchImages(context, project, result, toolbox, platform, []);
  context.reporter.success("lam.lock matches the project");
  context.reporter.result(
    {
      added: [],
      started: false,
      lockChanged: false,
      instances: Object.keys(verified.assets),
      notices: [],
    },
    "",
  );
}

/** Get the images of new instances and what they use, or of all enabled ones. */
async function fetchImages(
  { reporter }: Context,
  { model }: Project,
  { lock: locked }: Pick<LockResult, "lock">,
  { runtime, gate }: Toolbox,
  platform: string,
  added: readonly string[],
): Promise<void> {
  const names = selectInstances(model, { targets: added }).instances;
  const wanted = names.flatMap((name) =>
    Object.entries(locked.assets[name]!.images).map(([service, { ref, digests }]) => ({
      key: `${name}/${service}`,
      image: { ref, digest: digests[platform]! },
    })),
  );
  await ensureImages({ runtime, gate, emit: eventPrinter(reporter) }, wanted);
}

/** Start new instances when the project is running. Everything else stays as it is. */
async function startAdded(
  context: Context,
  dir: string,
  added: readonly string[],
): Promise<boolean> {
  if (added.length === 0) return false;
  const project = await readProject(dir);
  const { runtime } = await createToolbox(context, project);
  const { observed } = await inspectProject(context, project, runtime);
  if (!observed.services.some(({ status }) => status === "running")) return false;
  let session: Session;
  try {
    session = await prepareSession(context, project, { targets: added });
  } catch (error) {
    if (!(error instanceof LamError) || !SOLVED_LATER.includes(error.code)) throw error;
    context.reporter.warn(`not started: ${error.message}\n  hint: ${error.hint}`);
    return false;
  }
  // A changed neighbour is the business of the next `lam up`.
  session.changes.services = session.changes.services.map((change) =>
    change.action === "recreate" && !added.includes(instanceOfKey(change.service))
      ? { service: change.service, action: "unchanged", reasons: [] }
      : change,
  );
  await applySession(context, session, {}, "install");
  return true;
}

async function lock(
  context: Context,
  project: Project,
  { gate, resolver, runtime }: Toolbox,
  platform: string,
): Promise<LockResult> {
  const { images } = runtime;
  const previous = await readLock(project.dir);
  const { doc, model } = project;
  const input = { doc, project: model, previous, resolver, images, gate, platform };
  const result = await lockProject(input);
  for (const notice of result.notices) context.reporter.notice(notice);
  context.reporter.detail(`${gate.requests} network requests`);
  return result;
}

/** Problems the user solves by editing lam.yaml afterwards. They must not undo the installation. */
const SOLVED_LATER: readonly LamErrorCode[] = [
  "LAM_E_ENV_COLLISION",
  "LAM_E_CONFIRMATION_REQUIRED",
  "LAM_E_INTERPOLATION_UNRESOLVED",
  "LAM_E_PORT_IN_USE",
];

/** Plan the new instances, then the project, so that problems show up now and not on `lam up`. */
async function checkPlans(
  context: Context,
  { dir, model: project }: Project,
  { instances }: LockResult,
  { settings }: Toolbox,
  platform: string,
  added: readonly string[],
): Promise<void> {
  const check = async (targets: readonly string[]): Promise<void> => {
    try {
      await createPlan({
        project,
        projectDir: dir,
        projectId: project.name,
        instances,
        selection: selectInstances(project, { targets }),
        settings,
        platform,
        hostEnv: context.env,
        // Whether a port is free only matters when containers start.
        probe: {
          isFree: () => Promise.resolve(true),
          excludedRanges: () => Promise.resolve([]),
        },
      });
    } catch (error) {
      if (!(error instanceof LamError) || !SOLVED_LATER.includes(error.code)) throw error;
      if (targets.length === 0) context.reporter.warn(`${error.message}\n  hint: ${error.hint}`);
    }
  };
  for (const name of added) await check([name]);
  await check([]);
}

/** Write lam.yaml and lam.lock when they changed. Returns whether the lock did. */
export async function saveProject(
  before: Project,
  doc: YamlFile,
  lockText: string,
): Promise<boolean> {
  const { dir } = before;
  const previousLock = await readTextIfExists(lockPath(dir));
  const edited = doc.text !== before.doc.text;
  if (edited) await writeFileAtomic(lamYamlPath(dir), doc.text);
  // A checkout on Windows may have converted the line endings.
  if (previousLock?.replaceAll("\r\n", "\n") === lockText) return false;
  try {
    await writeFileAtomic(lockPath(dir), lockText);
  } catch (error) {
    if (edited) await writeFileAtomic(lamYamlPath(dir), before.doc.text);
    throw error;
  }
  return true;
}

function defaultName({ manifest }: ResolvedAsset): string {
  const { name } = manifest.metadata;
  if (name.length <= 31) return name;
  throw usage(`the name ${name} is too long for an instance`, "choose one with --as <instance>");
}

function splitPair(text: string, flag: string, example: string): [key: string, value: string] {
  const index = text.indexOf("=");
  // The text is not repeated in full, because it may contain a password.
  if (index > 0) return [text.slice(0, index), text.slice(index + 1)];
  throw usage(`${flag} expects ${example}`, `put references before ${flag}`);
}

function parsePorts(pairs: readonly string[]): Record<string, number> {
  return Object.fromEntries(
    pairs.map((pair) => {
      const [name, text] = splitPair(pair, "--port", "name=hostPort");
      if (!/^\d+$/.test(text)) throw usage(`--port ${name}: "${text}" is not a port number`);
      return [name, Number(text)];
    }),
  );
}

function parseParameters(pairs: readonly string[], asset: ResolvedAsset): Record<string, unknown> {
  const { parameters } = asset.manifest.spec;
  return Object.fromEntries(
    pairs.map((pair) => {
      const [name, text] = splitPair(pair, "--with", "name=value");
      const definition = Object.hasOwn(parameters, name) ? parameters[name] : undefined;
      if (!definition) {
        const match = closest(name, Object.keys(parameters));
        const names = Object.keys(parameters).join(", ");
        throw new LamError("LAM_E_PARAM_UNKNOWN", `unknown parameter \`${name}\``, {
          hint: match === undefined ? `valid parameters: ${names}` : `did you mean \`${match}\`?`,
        });
      }
      return [name, parseValue(name, text, definition)];
    }),
  );
}

/** Read a value the way its parameter is declared. Whether it is allowed is checked later. */
function parseValue(name: string, text: string, { type }: ParameterDefinition): unknown {
  const types = Array.isArray(type) ? type : [type];
  if (/^\s*[[{]/.test(text) && (types.includes("array") || types.includes("object"))) {
    try {
      return JSON.parse(text);
    } catch {
      throw usage(`--with ${name}: the value is not valid JSON`);
    }
  }
  if (types.includes("boolean") && /^(true|false)$/.test(text)) return text === "true";
  const isNumeric = types.includes("integer") || types.includes("number");
  if (isNumeric && text.trim() !== "" && !Number.isNaN(Number(text))) return Number(text);
  if (types.includes("array") && !types.includes("string")) {
    return text === "" ? [] : text.split(",").map((item) => item.trim());
  }
  return text;
}

export async function uninstall(
  context: Context,
  names: readonly string[],
  { purge = false }: { purge?: boolean } = {},
): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const { reporter } = context;
    const unique = [...new Set(names)];
    const doc = editProjectFile(
      project.doc,
      unique.map((name) => ({ op: "remove-instance", name })),
    );
    const parsed = parseProjectFile(doc.text, doc.path);
    if (!parsed.model) throw stillUsed(unique, parsed.issues);

    // Before the files change, so that a failing preStop step leaves everything as it was.
    const removed = await stopRemoved(context, project, unique, purge);
    if (removed?.cancelled) return;

    const lockFile = await readLock(dir);
    let lockChanged = false;
    if (lockFile) {
      const assets = Object.entries(lockFile.assets).filter(([name]) => !unique.includes(name));
      const text = renderLock({ ...lockFile, assets: Object.fromEntries(assets) });
      lockChanged = await saveProject(project, doc, text);
    } else await writeFileAtomic(lamYamlPath(dir), doc.text);

    // Ports become free again. Records of data stay for as long as the data.
    const state = await recoverState(context, { dir, doc, model: parsed.model });
    const ports = Object.entries(state.ports).filter(
      ([key]) => !unique.includes(key.split(".")[0]!),
    );
    await new StateStore(dir).write({ ...state, ports: Object.fromEntries(ports) });
    await refreshEnvFiles(context, { dir, doc, model: parsed.model });
    const deleted = removed?.volumes ?? [];
    for (const name of unique) {
      const purged = deleted.some((key) => instanceOfKey(key) === name);
      reporter.success(`removed ${name}; its data is ${purged ? "deleted" : "kept"}`);
    }
    reporter.result({ removed: unique, deletedVolumes: deleted, lockChanged }, "");
  });
}

/** Stop the containers of removed instances. Needs no Docker when there cannot be any. */
async function stopRemoved(
  context: Context,
  project: Project,
  names: readonly string[],
  purge: boolean,
) {
  try {
    return await stopInstances(context, project, names, { volumes: purge, kind: "uninstall" });
  } catch (error) {
    const missing = error instanceof LamError && error.code === "LAM_E_RUNTIME_UNAVAILABLE";
    if (!missing || purge) throw error;
    const { services, volumes } = await previewState(context, project);
    const used = [...Object.keys(services), ...Object.keys(volumes)].map(instanceOfKey);
    if (used.some((name) => names.includes(name))) throw error;
    return undefined;
  }
}

function stillUsed(
  names: readonly string[],
  issues: readonly { path: readonly (string | number)[] }[],
): LamError {
  const places = [...new Set(issues.map(({ path }) => path.join(".")))];
  return new LamError(
    "LAM_E_REFERENCE_UNKNOWN",
    `cannot remove ${names.join(", ")}: still used in lam.yaml by ${places.join(", ")}`,
    { hint: "remove or change those entries first" },
  );
}

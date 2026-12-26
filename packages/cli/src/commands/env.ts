import { mkdir } from "node:fs/promises";
import { join, posix } from "node:path";
import {
  ENV_FORMATS,
  LamError,
  type ObservedService,
  type Runtime,
  STATE_DIR,
  SHELL_NAMES,
  type ShellName,
  applicationEnv,
  detectShell,
  ensureStateDir,
  envText,
  envValues,
  instanceOutputs,
  isShellVariable,
  mergeEnvironment,
  redact,
  renderEnv,
  selectInstances,
  suggestionHint,
  withProjectLock,
} from "@lam/core";
import { type Connections, currentEnv, hasPorts, readConnections } from "../connections.js";
import {
  type Context,
  type Project,
  createToolbox,
  openProject,
  readProject,
  recoverState,
} from "../context.js";
import {
  approveEnvFiles,
  describeEnvFiles,
  envFileConflict,
  planEnvFiles,
  writeEnvFiles,
} from "../env-files.js";
import { table } from "../reporter.js";
import { prepareSession, stateWriter } from "../session.js";
import { applySession } from "./lifecycle.js";

export interface EnvOptions {
  format?: string;
  shell?: string;
  write?: boolean;
}

/** `lamctl env`: print the variables of the application, or write its files. */
export async function env(context: Context, options: EnvOptions): Promise<void> {
  const shell = oneOf("--shell", options.shell, SHELL_NAMES);
  const format = oneOf("--format", options.format, ENV_FORMATS) ?? (shell ? "shell" : "dotenv");
  if (shell && format !== "shell") throw usage("--shell only applies to --format shell");
  if (options.write) {
    if (options.format !== undefined || shell) {
      throw usage("--write takes the formats from env.outputs in lam.yaml");
    }
    return writeEnv(context);
  }
  const project = await openProject(context.cwd);
  const planned = currentEnv(context, await readConnections(context, project), [format]);
  const values = envValues(planned, format);
  if (format === "shell") {
    const impossible = Object.keys(values).filter((name) => !isShellVariable(name));
    if (impossible.length > 0) {
      context.reporter.notice(`shells cannot export ${impossible.join(", ")}`);
    }
  }
  const target: ShellName = shell ?? detectShell(context.env, context.os);
  const text = renderEnv(format, values, { shell: target }).replace(/\n$/, "");
  context.reporter.result({ format, variables: values, omitted: planned.omitted }, text);
}

async function writeEnv(context: Context): Promise<void> {
  const { dir } = await openProject(context.cwd);
  await withProjectLock(dir, async () => {
    const project = await readProject(dir);
    const { reporter } = context;
    const planned = currentEnv(context, await readConnections(context, project));
    const state = await recoverState(context, project);
    const changes = await planEnvFiles(project, planned, state);
    await approveEnvFiles(context, changes);
    const files = changes.map(({ file }) => file);
    if (await writeEnvFiles(context, project, files, state)) await stateWriter(project)(state);
    if (changes.length === 0) reporter.notice("env.outputs in lam.yaml names no files");
    else if (changes.every(({ action }) => action === "unchanged")) {
      reporter.success(`${files.map(({ path }) => path).join(", ")}: up to date`);
    }
    reporter.result({ envFiles: describeEnvFiles(changes) }, "");
  });
}

/**
 * Remove what an uninstalled instance left in the files of the application. Only touches files
 * that exist and belong to lamctl, and never fails the command that calls it.
 */
export async function refreshEnvFiles(context: Context, project: Project): Promise<void> {
  const { reporter } = context;
  if (project.model.env.outputs.length === 0) return;
  try {
    const connections = await readConnections(context, project);
    const { input, ports } = connections;
    const names = remaining(connections, project).filter((name) => hasPorts(input, name, ports));
    const state = await recoverState(context, project);
    const changes = await planEnvFiles(project, applicationEnv(input, { names, ports }), state);
    const outdated = changes.filter(({ action }) => action === "update");
    for (const change of outdated) {
      const conflict = envFileConflict(change);
      if (conflict) reporter.warn(`not updated: ${conflict.message}`);
    }
    const files = outdated.filter((change) => !envFileConflict(change)).map(({ file }) => file);
    if (await writeEnvFiles(context, project, files, state)) await stateWriter(project)(state);
  } catch (error) {
    if (!(error instanceof LamError)) throw error;
    reporter.warn(
      `the env files are out of date: ${error.message}\n  hint: run lamctl env --write`,
    );
  }
}

/** Instances the files should describe: those that run, or all when nothing does. */
function remaining({ running }: Connections, { model }: Project): string[] {
  const enabled = Object.keys(model.assets).filter((name) => model.assets[name]!.enabled);
  const active = enabled.filter((name) => running.has(name));
  return active.length > 0 ? active : enabled;
}

/** `lamctl outputs`: print how to reach one instance. */
export async function outputs(
  context: Context,
  name: string,
  key: string | undefined,
  { internal = false, showSecrets = false }: { internal?: boolean; showSecrets?: boolean },
): Promise<void> {
  const { reporter } = context;
  const project = await openProject(context.cwd);
  const { input, ports, running, services } = await readConnections(context, project);
  selectInstances(input.project, { targets: [name] });
  const { exports } = input.instances.get(name)!.asset.manifest.spec;
  if (key !== undefined && Object.hasOwn(exports, key)) {
    const file = exports[key]!;
    const container = services.find((item) => item.key === `${name}/${file.service}`);
    const { runtime } = await createToolbox(context, project, { forceOffline: true });
    const path = await exportFile(project, name, file.path, container, runtime);
    reporter.result({ instance: name, file: path }, path);
    return;
  }
  if (!hasPorts(input, name, ports)) {
    throw new LamError("LAM_E_SELECTION_INVALID", `${name} has not been started yet`, {
      hint: `run lamctl up ${name}`,
    });
  }
  if (!running.has(name)) reporter.notice(`${name} is not running`);
  const view = internal ? "internal" : "host";
  const all = instanceOutputs(input, name, ports)[view];
  if (key !== undefined && !Object.hasOwn(all, key)) {
    throw new LamError("LAM_E_SELECTION_INVALID", `${name} has no output named \`${key}\``, {
      hint: suggestionHint(key, [...Object.keys(all), ...Object.keys(exports)], "outputs"),
    });
  }
  const chosen = key === undefined ? all : { [key]: all[key]! };
  const shown = Object.fromEntries(
    Object.entries(chosen).map(([output, evaluated]) => [
      output,
      showSecrets ? evaluated.value : redact(evaluated),
    ]),
  );
  if (!showSecrets && Object.values(chosen).some(({ secret }) => secret)) {
    reporter.notice("secret values are hidden; --show-secrets prints them");
  }
  for (const file of key === undefined ? Object.keys(exports) : []) {
    const { description = "a file" } = exports[file]!;
    reporter.notice(`lamctl outputs ${name} ${file} copies ${description}`);
  }
  const text =
    key === undefined
      ? table(
          ["output", "value"],
          Object.entries(shown).map(([output, value]) => [output, envText(value)]),
        )
      : envText(shown[key]);
  reporter.result({ instance: name, view, outputs: shown }, text);
}

/** Copy a file out of a container into .lam/exports, and return where it is now. */
async function exportFile(
  { dir }: Project,
  instance: string,
  source: string,
  container: ObservedService | undefined,
  runtime: Runtime,
): Promise<string> {
  if (container?.status !== "running") {
    throw new LamError("LAM_E_SELECTION_INVALID", `${instance} is not running`, {
      hint: `run lamctl up ${instance}`,
    });
  }
  await ensureStateDir(join(dir, STATE_DIR));
  const folder = join(dir, STATE_DIR, "exports", instance);
  await mkdir(folder, { recursive: true });
  const path = join(folder, posix.basename(source));
  await runtime.copyFrom(container.containerId, source, path);
  return path;
}

/** `lamctl run`: start what the application needs, then the application itself. */
export async function run(
  context: Context,
  words: readonly string[],
  { up = true }: { up?: boolean },
): Promise<number> {
  const { reporter, services, signal, cwd, os } = context;
  // Standard output belongs to the program.
  reporter.reserveStdout();
  const { dir, ...project } = await openProject(cwd);
  const planned = up
    ? await withProjectLock(dir, async () => {
        const session = await prepareSession(context, await readProject(dir), {});
        await applySession(context, session, {}, "up");
        return session.plan.env;
      })
    : currentEnv(context, await readConnections(context, { dir, ...project }));
  if (signal?.aborted) throw new LamError("LAM_E_INTERRUPTED", "interrupted");
  const { env, replaced } = mergeEnvironment(context.env, envValues(planned, "dotenv"), os);
  if (replaced.length > 0) {
    reporter.warn(`replaced variables of your environment: ${replaced.join(", ")}`);
  }
  const [command, ...args] = words;
  return services.runChild({ command: command!, args, cwd, env });
}

function oneOf<Value extends string>(
  option: string,
  value: string | undefined,
  allowed: readonly Value[],
): Value | undefined {
  if (value === undefined || (allowed as readonly string[]).includes(value)) {
    return value as Value | undefined;
  }
  throw usage(`${option} must be one of ${allowed.join(", ")}`);
}

const usage = (message: string): LamError => new LamError("LAM_E_USAGE", message);

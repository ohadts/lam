import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type Environment,
  type EffectiveSettings,
  LamError,
  type MockAdminFactory,
  type GlobalConfig,
  type LoadedFile,
  type LockFile,
  ManifestCache,
  NetworkGate,
  type PortProbe,
  type Reachable,
  type ProjectFile,
  type GitClient,
  type NpmClient,
  type ReleaseIndex,
  Resolver,
  type Runtime,
  type StateFile,
  StateStore,
  type YamlFile,
  canonicalPath,
  identifyProject,
  issuesToError,
  lamHome,
  loadGlobalConfig,
  loadLockFile,
  loadProjectFile,
  loadProjectsRegistry,
  pathKind,
  resolveSettings,
} from "@lam/core";
import type { Output, Reporter } from "./reporter.js";
import type { ChildOptions } from "./run/child.js";

export interface GlobalFlags {
  cwd?: string;
  json?: boolean;
  offline?: boolean;
  profile?: string;
  quiet?: boolean;
  verbose?: boolean;
  debug?: boolean;
  color?: boolean;
  yes?: boolean;
}

export interface RuntimeOptions {
  /** Folder for what lamctl remembers about images. */
  imageCacheDir: string;
  signal?: AbortSignal | undefined;
}

export interface ChoiceOption {
  value: string;
  hint: string;
  selected: boolean;
}

export interface Screen extends Output {
  columns?: number;
  rows?: number;
}

/** The outside world, replaced in tests. */
export interface Services {
  catalogDir: string;
  releaseIndex?: ReleaseIndex;
  /** Runs git, with copies of repositories below `root`. */
  git: (options: { root: string; signal?: AbortSignal | undefined }) => GitClient;
  /** Runs npm with the configuration that applies in `cwd`. */
  npm: (options: { cwd: string; signal?: AbortSignal | undefined }) => NpmClient;
  runtime: (options: RuntimeOptions) => Runtime;
  probe: PortProbe;
  /** Tests whether a host answers, once a download fails or stands still. */
  reachable: Reachable;
  /** Free bytes on the disk that holds a folder. */
  freeSpace: (path: string) => Promise<number>;
  /** Connects to the server of an http-mock. */
  mockAdmin: MockAdminFactory;
  /** Platform to assume while Docker is not asked, such as linux/amd64. */
  platform: string;
  /** Ask the user. Missing when there is no terminal. */
  ask?: ((question: string) => Promise<string>) | undefined;
  /** Let the user select from a list. Missing when there is no terminal. */
  choose?:
    | ((message: string, options: readonly ChoiceOption[]) => Promise<string[] | undefined>)
    | undefined;
  /** Report single keys until the returned function is called. Missing when there is no terminal. */
  keys?: ((onKey: (key: string) => void) => () => void) | undefined;
  /** The terminal, for pictures that change. */
  screen?: Screen | undefined;
  /** The clock, for commands that repeat something. */
  now?: () => number;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Whether commands in containers get a terminal. */
  tty: boolean;
  /** Resolves to false when no browser could be opened. */
  openUrl: (url: string) => Promise<boolean>;
  /** Run a program on this machine and return its exit code. */
  runChild: (options: Pick<ChildOptions, "command" | "args" | "cwd" | "env">) => Promise<number>;
}

export interface Context {
  /** Absolute folder the command works in, after applying -C. */
  cwd: string;
  env: Environment;
  /** Operating system of this machine. */
  os: NodeJS.Platform;
  flags: GlobalFlags;
  reporter: Reporter;
  services: Services;
  /** Aborted by Ctrl-C. */
  signal?: AbortSignal | undefined;
}

/** Everything needed to resolve assets and run containers. */
export interface Toolbox {
  settings: EffectiveSettings;
  gate: NetworkGate;
  cache: ManifestCache;
  resolver: Resolver;
  runtime: Runtime;
  /** Generators this user approved earlier. */
  generatorApprovals: GlobalConfig["generatorApprovals"];
  /** Licenses this user accepted earlier. */
  acceptedEulas: GlobalConfig["acceptedEulas"];
}

export async function createToolbox(
  { cwd, env, flags, reporter, services, signal }: Context,
  project?: Project,
  {
    forceOffline = false,
    registries,
  }: {
    forceOffline?: boolean;
    /** Use only these instead of the configured ones. */
    registries?: Readonly<Record<string, string>>;
  } = {},
): Promise<Toolbox> {
  const global = await loadGlobalConfig(lamHome(env));
  const settings = resolveSettings({
    cli: flags.offline ? { offline: true } : {},
    env,
    project: project?.model.settings,
    global,
  });
  const gate = new NetworkGate({
    offline: forceOffline || settings.offline,
    ...(forceOffline ? { hint: "run lamctl install first" } : {}),
    reachable: services.reachable,
    env,
  });
  const cache = new ManifestCache(settings.cacheDir);
  const { catalogDir, releaseIndex } = services;
  const projectDir = project?.dir ?? cwd;
  const resolver = new Resolver({
    projectDir,
    catalogDir,
    releaseIndex,
    // A project decides about the names it uses.
    registries: registries ?? { ...global.registries, ...project?.model.registries },
    git: services.git({ root: join(lamHome(env), "registries"), signal }),
    npm: services.npm({ cwd: projectDir, signal }),
    onStale: (url) =>
      reporter.warn(`${url} cannot be reached; using the copy of the last lamctl registry sync`),
    cache,
    gate,
  });
  const runtime = services.runtime({ imageCacheDir: join(settings.cacheDir, "images"), signal });
  const { generatorApprovals, acceptedEulas } = global;
  return { settings, gate, cache, resolver, runtime, generatorApprovals, acceptedEulas };
}

export interface Project {
  dir: string;
  /** lam.yaml as it was read. */
  doc: YamlFile;
  model: ProjectFile;
}

export const lamYamlPath = (dir: string): string => join(dir, "lam.yaml");
export const lockPath = (dir: string): string => join(dir, "lam.lock");

/** The folder with lam.yaml, searching upwards like npm does. */
export async function findProjectDir(cwd: string): Promise<string | undefined> {
  for (let dir = cwd; ; dir = dirname(dir)) {
    if ((await pathKind(lamYamlPath(dir))) === "file") return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

export async function openProject(cwd: string): Promise<Project> {
  const dir = await findProjectDir(cwd);
  if (dir === undefined) {
    throw new LamError("LAM_E_PROJECT_NOT_FOUND", `there is no lam.yaml in ${cwd} or above it`);
  }
  return readProject(dir);
}

export async function readProject(dir: string): Promise<Project> {
  const { doc, model } = requireValid(await loadProjectFile(lamYamlPath(dir)));
  return { dir, doc, model };
}

export function requireValid<Model>(file: LoadedFile<Model>): { doc: YamlFile; model: Model } {
  const { doc, model, issues } = file;
  if (model === undefined) throw issuesToError(issues, doc.path);
  return { doc, model };
}

export function readLock(dir: string): Promise<LockFile | undefined> {
  return loadLockFile(lockPath(dir));
}

/** An instance and, for a private one, the instances it belongs to. The declared one is last. */
export function ownerNames(lock: LockFile | undefined, name: string): string[] {
  const parent = lock?.assets[name]?.managedBy;
  return parent === undefined ? [name] : [name, ...ownerNames(lock, parent)];
}

/** The declared instance a private one belongs to, or the name itself. */
export const ownerOf = (lock: LockFile | undefined, name: string): string =>
  ownerNames(lock, name).at(-1)!;

/** The state as it would be used, without writing anything. A damaged file counts as missing. */
export async function previewState(context: Context, project: Project): Promise<StateFile> {
  const inspection = await new StateStore(project.dir).inspect();
  const state = inspection.status === "ok" ? inspection.state : undefined;
  return (await identify(context, project, state)).state;
}

/** Read and repair the state for a command that changes the project. Needs the project lock. */
export async function recoverState(context: Context, project: Project): Promise<StateFile> {
  const { state, notice } = await new StateStore(project.dir).recover();
  if (notice) context.reporter.warn(notice);
  const identified = await identify(context, project, state);
  if (identified.notice) context.reporter.notice(identified.notice);
  return identified.state;
}

/** Which project this folder is. `labelled` are the projects found on Docker resources. */
export async function identify(
  { env }: Context,
  { dir, model }: Project,
  state: StateFile | undefined,
  labelled: readonly { id: string; path: string }[] = [],
) {
  const registry = await loadProjectsRegistry(lamHome(env));
  return identifyProject({ dir, name: model.name, state, registry, labelled });
}

/**
 * Convert a file reference typed on the command line, which is relative to the current folder,
 * into one relative to lam.yaml. Other references stay as they are.
 */
export async function toProjectRef(ref: string, cwd: string, projectDir: string): Promise<string> {
  const isFile = /^\.{0,2}[\\/]/.test(ref) || /^[a-z]:[\\/]/i.test(ref);
  if (!isFile || (sep === "/" && ref.includes("\\"))) return ref;
  const root = await canonicalPath(projectDir);
  const path = relative(root, await canonicalPath(resolve(cwd, ref)));
  if (isAbsolute(path)) {
    throw new LamError("LAM_E_REF_INVALID", `${ref} is on another drive than the project`, {
      hint: "copy the asset into the project",
    });
  }
  const portable = path.split(sep).join("/");
  return portable.startsWith("../") ? portable : `./${portable}`;
}

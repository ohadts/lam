import { homedir } from "node:os";
import { type Document, isSeq, parseDocument } from "yaml";
import { withSharedFileLock } from "../state/project-lock.js";
import { writeFileAtomic } from "../util/atomic.js";
import { isAbsolute, join, resolve } from "node:path";
import { LamError } from "../errors/lam-error.js";
import { fromZodIssues, issuesToError } from "../issues.js";
import { parseMachineFile } from "../load.js";
import { Settings, parseDuration } from "../schema/common.js";
import { type GlobalConfig, GlobalConfigSchema } from "../schema/machine-files.js";
import { readTextIfExists } from "../util/files.js";

export type Environment = Readonly<Record<string, string | undefined>>;

/** `LAM_HOME`, by default `~/.lam`. */
export function lamHome(env: Environment): string {
  return resolve(env.LAM_HOME || join(homedir(), ".lam"));
}

export async function loadGlobalConfig(home: string): Promise<GlobalConfig> {
  const path = join(home, "config.yaml");
  const text = await readTextIfExists(path);
  if (text === undefined || text.trim() === "") return GlobalConfigSchema.parse({});
  const { model, issues } = parseMachineFile("config", text, path);
  if (!model) throw issuesToError(issues, path);
  return model;
}

/**
 * Add entries to a list in the global configuration. The file may have been written by hand, so
 * its comments and everything else stay.
 */
export async function updateGlobalConfig(
  home: string,
  field: "generatorApprovals" | "acceptedEulas",
  entries: readonly GlobalConfig["generatorApprovals" | "acceptedEulas"][number][],
): Promise<void> {
  await editGlobalConfig(home, (document) => {
    const present = document.get(field);
    for (const entry of entries) {
      if (isSeq(present)) present.add(document.createNode(entry));
      else
        document.setIn(
          [field],
          [...((document.toJS() as GlobalConfig | null)?.[field] ?? []), entry],
        );
    }
  });
}

/** Add, replace or, without a locator, remove a registry of the global configuration. */
export async function setGlobalRegistry(
  home: string,
  name: string,
  locator: string | undefined,
): Promise<void> {
  await editGlobalConfig(home, (document) => {
    if (locator === undefined) document.deleteIn(["registries", name]);
    else document.setIn(["registries", name], locator);
  });
}

async function editGlobalConfig(home: string, edit: (document: Document) => void): Promise<void> {
  const path = join(home, "config.yaml");
  await withSharedFileLock(`${path}.lock`, async () => {
    // Refuse to change a file lamctl cannot read.
    await loadGlobalConfig(home);
    const document = parseDocument((await readTextIfExists(path)) ?? "");
    edit(document);
    await writeFileAtomic(path, document.toString({ lineWidth: 0 }), { mode: 0o600 });
  });
}

export interface EffectiveSettings {
  offline: boolean;
  waitTimeoutMs: number;
  bindAddress: string;
  portRange: [from: number, to: number];
  cacheDir: string;
}

const DEFAULTS: {
  [Field in "waitTimeout" | "bindAddress" | "portRange"]: NonNullable<Settings[Field]>;
} = {
  waitTimeout: "120s",
  bindAddress: "127.0.0.1",
  portRange: [20000, 29999],
};

const VARIABLES = {
  waitTimeout: "LAM_WAIT_TIMEOUT",
  bindAddress: "LAM_BIND_ADDRESS",
  portRange: "LAM_PORT_RANGE",
} as const;

function settingsFromEnvironment(env: Environment): Settings {
  const settings: Record<string, unknown> = {};
  for (const [field, variable] of Object.entries(VARIABLES)) {
    const text = env[variable];
    if (!text) continue;
    const value = field === "portRange" ? text.split("-").map(Number) : text;
    const result = Settings.safeParse({ [field]: value });
    if (!result.success) {
      const [issue] = fromZodIssues(result.error.issues);
      const expected = field === "portRange" ? "expected a range such as 20000-29999" : undefined;
      throw new LamError("LAM_E_SCHEMA_INVALID", `${variable}: ${expected ?? issue?.message}`, {
        hint: `correct or unset ${variable}`,
      });
    }
    Object.assign(settings, result.data);
  }
  return settings;
}

function isOn(text: string | undefined): boolean {
  return text !== undefined && !["", "0", "false", "no", "off"].includes(text.toLowerCase());
}

/**
 * Combine all sources of settings: command line, then environment, project, global config and
 * defaults (specs/03 §1). Offline is the exception: any source can turn it on, none can turn it
 * off again.
 */
export function resolveSettings(sources: {
  cli?: Settings;
  env: Environment;
  project?: Settings | undefined;
  global: GlobalConfig;
}): EffectiveSettings {
  const { cli = {}, env, project = {}, global } = sources;
  const layers = [cli, settingsFromEnvironment(env), project, global.settings];
  const pick = <Field extends keyof typeof DEFAULTS>(
    field: Field,
  ): NonNullable<Settings[Field]> => {
    const layer = layers.find((candidate) => candidate[field] !== undefined);
    return layer?.[field] ?? DEFAULTS[field];
  };
  const home = lamHome(env);
  return {
    offline: isOn(env.LAM_OFFLINE) || layers.some((layer) => layer.offline === true),
    waitTimeoutMs: parseDuration(pick("waitTimeout")),
    bindAddress: pick("bindAddress"),
    portRange: pick("portRange"),
    cacheDir: cacheDirectory(global.cacheDir, home),
  };
}

function cacheDirectory(configured: string | undefined, home: string): string {
  if (configured === undefined) return join(home, "cache");
  if (/^~[\\/]/.test(configured)) return join(homedir(), configured.slice(2));
  return isAbsolute(configured) ? configured : resolve(home, configured);
}

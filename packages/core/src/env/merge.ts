import type { Environment } from "../config/settings.js";
import { type EnvValues, envText } from "./render.js";

export interface MergedEnvironment {
  env: Record<string, string>;
  /** Variables of the host that got another value. Names only. */
  replaced: string[];
}

/** Environment of a child process: that of the host, with the variables of lamctl taking priority. */
export function mergeEnvironment(
  host: Environment,
  values: EnvValues,
  platform: NodeJS.Platform,
): MergedEnvironment {
  const env: Record<string, string> = {};
  // Windows does not distinguish the case of names, so the variant of the host has to go.
  const keyOf = (name: string): string => (platform === "win32" ? name.toLowerCase() : name);
  const own = new Map(Object.entries(values).map(([name, value]) => [keyOf(name), envText(value)]));
  const replaced: string[] = [];
  for (const [name, value] of Object.entries(host)) {
    if (value === undefined) continue;
    const other = own.get(keyOf(name));
    if (other === undefined) env[name] = value;
    else if (other !== value) replaced.push(name);
  }
  for (const [name, value] of Object.entries(values)) env[name] = envText(value);
  return { env, replaced };
}

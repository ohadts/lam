import type { Environment } from "../config/settings.js";
import { LamError } from "../errors/lam-error.js";
import type { ResolvedInstances } from "../resolve/lock.js";
import type { AssetSpec } from "../schema/asset-manifest.js";
import type { GlobalConfig } from "../schema/machine-files.js";

/** Accepts licenses for one run, as a list of IDs separated by commas. */
export const ACCEPT_VARIABLE = "LAM_ACCEPT_EULA";

export interface RequiredLicense extends NonNullable<AssetSpec["eula"]> {
  /** Instances whose images need it. */
  instances: string[];
}

/**
 * Licenses of the given instances that nobody accepted on this machine (ADR-013), each once.
 * Private instances have to be among the names.
 */
export function missingLicenses(
  instances: ResolvedInstances,
  names: Iterable<string>,
  accepted: GlobalConfig["acceptedEulas"],
  env: Environment,
): RequiredLicense[] {
  const known = new Set([
    ...accepted.map(({ id }) => id),
    ...(env[ACCEPT_VARIABLE] ?? "").split(",").map((id) => id.trim()),
  ]);
  const missing = new Map<string, RequiredLicense>();
  for (const name of names) {
    const eula = instances.get(name)?.asset.manifest.spec.eula;
    if (!eula || known.has(eula.id)) continue;
    const entry = missing.get(eula.id);
    if (entry) entry.instances.push(name);
    else missing.set(eula.id, { ...eula, instances: [name] });
  }
  return [...missing.values()];
}

export function licenseError(missing: readonly RequiredLicense[]): LamError {
  const lines = missing.map(
    ({ id, url, instances }) => `${instances.join(", ")}: accept the license ${id} first: ${url}`,
  );
  const ids = missing.map(({ id }) => id).join(",");
  return new LamError("LAM_E_EULA_REQUIRED", lines.join("\n"), {
    hint: `read it, then run the command in a terminal, or set ${ACCEPT_VARIABLE}=${ids}`,
    details: { licenses: missing },
  });
}

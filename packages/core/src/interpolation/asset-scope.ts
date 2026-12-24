import { definitionAt, isSecretParameter } from "../params/parameters.js";
import type { AssetSpec } from "../schema/asset-manifest.js";
import { getIn } from "../util/data.js";
import type { Scope } from "./evaluate.js";

/** The values a manifest can refer to, for one instance and one view (specs/04 §2). */
export interface AssetScopeData {
  params: Readonly<Record<string, unknown>>;
  /** Container ports by name. */
  ports: Readonly<Record<string, number>>;
  service: Readonly<Record<string, { host: string; ports: Readonly<Record<string, number>> }>>;
  seed?: Readonly<Record<string, string>>;
  instance: { name: string };
  project: { name: string; dir: string };
  lam: { generatedDir: string };
}

/** Scope over the data of an instance. Values of secret parameters are flagged as secret. */
export function assetScope(spec: AssetSpec, data: AssetScopeData): Scope {
  return {
    roots: [...Object.keys(data), "requires"],
    lookup(path) {
      const isParameter = path[0] === "params";
      const value = getIn(data, path);
      if (value !== undefined) {
        const secret = isParameter && isSecretParameter(spec.parameters, path.slice(1));
        return { value, secret };
      }
      // A declared parameter that was left out has no value, but referring to it is no mistake.
      const declared = isParameter && definitionAt(spec.parameters, path.slice(1)) !== undefined;
      return declared ? { value: null, secret: false } : undefined;
    },
  };
}

export function containerPorts(spec: AssetSpec): Record<string, number> {
  return Object.fromEntries(
    Object.values(spec.services).flatMap((service) =>
      service.ports.map((port) => [port.name, port.container] as const),
    ),
  );
}

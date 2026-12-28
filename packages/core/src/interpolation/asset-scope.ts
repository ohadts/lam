import { definitionAt, isSecretParameter } from "../params/parameters.js";
import type { AssetSpec } from "../schema/asset-manifest.js";
import { getIn } from "../util/data.js";
import type { Evaluated, Scope } from "./evaluate.js";
import type { PathSegment } from "./parser.js";

export interface ServiceEndpoints {
  host: string;
  ports: Readonly<Record<string, number>>;
  /** Published ports in both views, for software that announces its own address. */
  hostPorts: Readonly<Record<string, number>>;
}

/** The values a manifest can refer to, for one instance and one view (specs/04 §2). */
export interface AssetScopeData {
  params: Readonly<Record<string, unknown>>;
  /** Container ports by name. */
  ports: Readonly<Record<string, number>>;
  service: Readonly<Record<string, ServiceEndpoints>>;
  seed?: Readonly<Record<string, string>>;
  instance: { name: string };
  project: { name: string; dir: string };
  lam: {
    generatedDir: string;
    /** Folder for the mocks of this instance, relative to the project. */
    mocksDir: string;
  };
}

/** Looks up `requires.<alias>.…`. The path is given without its root. */
export type RequiresLookup = (path: readonly PathSegment[]) => Evaluated | undefined;

/** Scope over the data of an instance. Values of secret parameters are flagged as secret. */
export function assetScope(
  spec: AssetSpec,
  data: AssetScopeData,
  requires?: RequiresLookup,
): Scope {
  return {
    roots: [...Object.keys(data), "requires"],
    lookup(path) {
      if (path[0] === "requires") return requires?.(path.slice(1));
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

/** Whether a mount is left out, because its source is a parameter that was left out. */
export function isOmittedMount(source: string, params: Readonly<Record<string, unknown>>): boolean {
  const [, name] = /^\$\{\s*params\.(\w+)\s*\}$/.exec(source) ?? [];
  return name !== undefined && (params[name] ?? null) === null;
}

/** Where the mocks of an instance are kept unless lam.yaml says otherwise. */
export const mocksDirOf = (instance: string): string => `lam/mocks/${instance}`;

export function containerPorts(spec: AssetSpec): Record<string, number> {
  return Object.fromEntries(
    Object.values(spec.services).flatMap((service) =>
      service.ports.map((port) => [port.name, port.container] as const),
    ),
  );
}

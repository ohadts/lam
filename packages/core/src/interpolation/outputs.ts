import { LamError } from "../errors/lam-error.js";
import { type AssetSpec, normalizeOutput } from "../schema/asset-manifest.js";
import { getIn } from "../util/data.js";
import { findCycles } from "../util/graph.js";
import { type Evaluated, type Scope, evaluate } from "./evaluate.js";
import { referencesIn } from "./references.js";

type Outputs = AssetSpec["outputs"];

/** Which outputs each output refers to. Strings that do not parse contribute no edges. */
export function outputGraph(outputs: Outputs): Map<string, string[]> {
  return new Map(
    Object.entries(outputs).map(([name, output]) => {
      const { value } = normalizeOutput(output);
      let references: ReturnType<typeof referencesIn> = [];
      try {
        if (typeof value === "string") references = referencesIn(value);
      } catch (error) {
        if (!(error instanceof LamError)) throw error;
      }
      return [
        name,
        references.filter(([root]) => root === "outputs").map(([, key]) => String(key)),
      ];
    }),
  );
}

export function cycleError(cycle: readonly string[]): LamError {
  return new LamError(
    "LAM_E_INTERPOLATION_CYCLE",
    `outputs refer to each other in a circle: ${cycle.join(" → ")}`,
  );
}

/** Scope that adds `outputs.*` to another one, evaluating each output on first use. */
export function outputsScope(outputs: Outputs, base: Scope): Scope {
  const [cycle] = findCycles(outputGraph(outputs));
  if (cycle) throw cycleError(cycle);
  const cache = new Map<string, Evaluated>();
  const scope: Scope = {
    roots: [...base.roots, "outputs"],
    lookup(path) {
      const [root, name, ...rest] = path;
      if (root !== "outputs") return base.lookup(path);
      if (typeof name !== "string" || !Object.hasOwn(outputs, name)) return undefined;
      let result = cache.get(name);
      if (!result) {
        const { value, secret } = normalizeOutput(outputs[name]!);
        result = typeof value === "string" ? evaluate(value, scope) : { value, secret: false };
        result = { value: result.value, secret: result.secret || secret };
        cache.set(name, result);
      }
      const value = getIn(result.value, rest);
      return value === undefined ? undefined : { value, secret: result.secret };
    },
  };
  return scope;
}

/** Evaluate all outputs of an asset. Throws on cycles and unresolved references. */
export function evaluateOutputs(outputs: Outputs, base: Scope): Record<string, Evaluated> {
  const scope = outputsScope(outputs, base);
  return Object.fromEntries(
    Object.keys(outputs).map((name) => [name, scope.lookup(["outputs", name])!]),
  );
}

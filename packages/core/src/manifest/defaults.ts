import { type Evaluated, type Scope, evaluate } from "../interpolation/evaluate.js";
import { outputGraph, outputsScope } from "../interpolation/outputs.js";
import type { PathSegment } from "../interpolation/parser.js";
import { referencesIn } from "../interpolation/references.js";
import type { Issue } from "../issues.js";
import { isSecretParameter, validateParameters } from "../params/parameters.js";
import type { AssetSpec } from "../schema/asset-manifest.js";
import { issueFrom } from "../schema/parse.js";
import {
  containerPathProblem,
  pathsOverlap,
  relativePathProblem,
  samePath,
} from "../util/paths.js";
import { type DataPath, formatPath, getIn } from "../util/data.js";
import { findCycles } from "../util/graph.js";
import { interpolatedStrings } from "./references.js";

const PLACEHOLDER_HOST = "127.0.0.1";

/** Values for everything a manifest can refer to that is known before any project exists. */
function placeholderScope(spec: AssetSpec, params: Record<string, unknown>): Scope {
  const service: Record<string, { host: string; ports: Record<string, number> }> = {};
  const ports: Record<string, number> = {};
  for (const [name, definition] of Object.entries(spec.services)) {
    const own = definition.ports.map((port) => [port.name, port.container] as const);
    service[name] = { host: PLACEHOLDER_HOST, ports: Object.fromEntries(own) };
    Object.assign(ports, Object.fromEntries(own));
  }
  const seed = Object.fromEntries(
    Object.keys(spec.data.seed?.accepts ?? {}).map((name) => [name, `/seed/${name}`]),
  );
  const data: Record<string, unknown> = {
    params,
    ports,
    service,
    seed,
    instance: { name: "example" },
    project: { name: "example", dir: "/project" },
    lam: { generatedDir: "/project/.lam/generated/example" },
  };
  return {
    roots: [...Object.keys(data), "requires"],
    lookup(path) {
      const value = getIn(data, path);
      if (value === undefined) return undefined;
      const secret = path[0] === "params" && isSecretParameter(spec.parameters, path.slice(1));
      return { value, secret };
    },
  };
}

export interface DefaultEvaluation {
  issues: Issue[];
  /** Value of an interpolated string, or undefined when it depends on something unknown. */
  valueAt(path: DataPath): unknown;
}

/**
 * Evaluate every string with default parameters. Strings that depend on a required parameter or
 * on another asset cannot be evaluated yet and are skipped.
 */
export function evaluateDefaults(
  spec: AssetSpec,
  skip: ReadonlySet<string> = new Set(),
): DefaultEvaluation {
  const issues: Issue[] = [];
  const values = new Map<string, Evaluated>();
  const evaluation: DefaultEvaluation = {
    issues,
    valueAt: (path) => values.get(formatPath(path))?.value,
  };
  // Cycles are reported separately, and nothing can be evaluated while there are any.
  if (findCycles(outputGraph(spec.outputs)).length > 0) return evaluation;

  const params: Record<string, unknown> = {};
  const unknownParams = new Set<string>();
  for (const [name, definition] of Object.entries(spec.parameters)) {
    // One at a time, so that a problem with one parameter does not hide the others.
    const result = validateParameters({ [name]: definition }, {});
    if (result.values) params[name] = result.values[name];
    else unknownParams.add(name);
  }
  const scope = outputsScope(spec.outputs, placeholderScope(spec, params));

  const outputPath = (name: string): DataPath => {
    const output = spec.outputs[name];
    return ["spec", "outputs", name, ...(typeof output === "object" ? ["value"] : [])];
  };
  const failed = new Set<string>();
  const isUnknown = (path: readonly PathSegment[]): boolean => {
    const [root, segment] = path;
    const name = String(segment);
    if (root === "params") return unknownParams.has(name) || !Object.hasOwn(spec.parameters, name);
    if (root === "outputs") {
      if (!Object.hasOwn(spec.outputs, name)) return true;
      if (evaluation.valueAt(outputPath(name)) !== undefined) return false;
      evaluateAt(outputPath(name), spec.outputs[name]!);
      return failed.has(formatPath(outputPath(name)));
    }
    return scope.lookup(path) === undefined;
  };
  const evaluateAt = (path: DataPath, source: unknown): void => {
    const text: unknown =
      typeof source === "object" && source !== null ? (source as { value: unknown }).value : source;
    const key = formatPath(path);
    if (typeof text !== "string" || values.has(key) || failed.has(key)) return;
    if (skip.has(key) || referencesIn(text).some(isUnknown)) {
      failed.add(key);
      return;
    }
    try {
      values.set(key, evaluate(text, scope));
    } catch (error) {
      failed.add(key);
      issues.push(issueFrom(error, path));
    }
  };
  for (const [path, text] of interpolatedStrings(spec)) evaluateAt(path, text);
  return evaluation;
}

/** Checks on values that are only known once defaults are filled in. */
export function checkManifestDefaults(spec: AssetSpec, evaluation: DefaultEvaluation): Issue[] {
  const issues: Issue[] = [];
  const add = (code: Issue["code"], message: string, path: DataPath): void => {
    issues.push({ code, severity: "error", message, path });
  };
  const text = (path: DataPath): string | undefined => {
    const value = evaluation.valueAt(path);
    return value === undefined || typeof value === "string" ? value : JSON.stringify(value);
  };

  for (const [name, service] of Object.entries(spec.services)) {
    const base = ["spec", "services", name];
    const imagePath = [...base, "image"];
    // Without a value, judge the literal text: `postgres:${params.version}` clearly has a tag.
    const image = text(imagePath) ?? service.image.replace(/\$\{[^}]*\}/g, "x");
    issues.push(...checkImage(image, service.allowLatest, imagePath));

    service.mounts.forEach((_, index) => {
      const path = [...base, "mounts", index, "source"];
      const source = text(path);
      const problem = source === undefined ? undefined : relativePathProblem(source);
      if (problem) add("LAM_E_PATH_ESCAPE", `path "${source}" ${problem}`, path);
    });

    const targets: { kind: string; target: string; path: DataPath }[] = [];
    const collect = (kind: "volumes" | "files" | "mounts", field: string, count: number): void => {
      for (let index = 0; index < count; index++) {
        const path = [...base, kind, index, field];
        const target = text(path);
        if (target === undefined) continue;
        const problem = containerPathProblem(target);
        if (problem) {
          add("LAM_E_SCHEMA_INVALID", `path "${target}" ${problem}`, path);
          continue;
        }
        const clash = targets.find((other) => clashes(kind, target, other.kind, other.target));
        if (clash) {
          add(
            "LAM_E_NAME_DUPLICATE",
            `container path ${target} overlaps ${clash.target} (${formatPath(clash.path)})`,
            path,
          );
        }
        targets.push({ kind, target, path });
      }
    };
    collect("volumes", "path", service.volumes.length);
    collect("files", "target", service.files.length);
    collect("mounts", "target", service.mounts.length);
  }
  return issues;
}

/** A single file may sit inside a volume. Every other overlap would hide content. */
function clashes(kindA: string, a: string, kindB: string, b: string): boolean {
  const kinds = new Set([kindA, kindB]);
  if (kinds.size === 2 && kinds.has("volumes") && kinds.has("files")) return samePath(a, b);
  return pathsOverlap(a, b);
}

function checkImage(image: string, allowLatest: boolean, path: DataPath): Issue[] {
  if (/@sha256:[0-9a-f]{64}$/.test(image)) return [];
  const tag = /:([^:/]+)$/.exec(image)?.[1];
  if (tag !== undefined && tag !== "latest") return [];
  const message =
    tag === undefined ? `image ${image} has no tag` : `image ${image} uses the tag \`latest\``;
  return [
    {
      code: "LAM_E_IMAGE_UNTAGGED",
      severity: allowLatest ? "warning" : "error",
      message,
      path,
    },
  ];
}

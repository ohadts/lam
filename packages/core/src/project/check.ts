import { posix } from "node:path";
import { unknownRoot } from "../interpolation/evaluate.js";
import { checkFilter } from "../interpolation/filters.js";
import { formatReference } from "../interpolation/parser.js";
import { expressionsIn } from "../interpolation/references.js";
import type { Issue } from "../issues.js";
import { validateParameters } from "../params/parameters.js";
import type { AssetManifest } from "../schema/asset-manifest.js";
import { type ProjectFile, REQUIRES_KEY, RESERVED_INSTANCE_NAMES } from "../schema/project-file.js";
import { issueFrom } from "../schema/parse.js";
import { type DataPath, isRecord, keysIn } from "../util/data.js";
import { suggestionHint } from "../util/suggest.js";

const VAR_ROOTS = ["assets", "env"];

/** Files and folders with another purpose, which an output would destroy. */
const RESERVED_FILES = /^(\.|\.lam|\.git|lam\.yaml|lam\.lock|\.gitignore|\.gitattributes)(\/|$)/;

/** Checks on lam.yaml that need nothing but the file itself (specs/03 §1). */
export function checkProject(project: ProjectFile, raw: unknown = project): Issue[] {
  const issues: Issue[] = [];
  const instances = keysIn(raw, ["assets"]);

  const checkInstance = (name: string, path: DataPath, at: "key" | "value" = "value"): void => {
    if (instances.includes(name)) return;
    issues.push({
      code: "LAM_E_REFERENCE_UNKNOWN",
      severity: "error",
      message: `there is no instance named \`${name}\``,
      hint: suggestionHint(name, instances, "instances"),
      path,
      at,
    });
  };

  for (const name of instances) {
    if (!RESERVED_INSTANCE_NAMES.includes(name)) continue;
    issues.push({
      code: "LAM_E_NAME_RESERVED",
      severity: "error",
      message: `\`${name}\` is a reserved name`,
      path: ["assets", name],
      at: "key",
    });
  }

  for (const [name, instance] of Object.entries(project.assets)) {
    for (const [alias, provider] of Object.entries(instance.with[REQUIRES_KEY] ?? {})) {
      const path = ["assets", name, "with", REQUIRES_KEY, alias];
      checkInstance(provider, path);
      if (provider === name) {
        issues.push({
          code: "LAM_E_DEPENDENCY_CYCLE",
          severity: "error",
          message: `\`${name}\` cannot provide its own requirement`,
          path,
        });
      }
    }
  }

  for (const [profile, members] of Object.entries(project.profiles)) {
    members.forEach((name, index) => checkInstance(name, ["profiles", profile, index]));
  }
  project.env.include?.forEach((name, index) => checkInstance(name, ["env", "include", index]));
  for (const name of Object.keys(project.env.prefix)) {
    checkInstance(name, ["env", "prefix", name], "key");
  }

  const outputPaths = new Set<string>();
  project.env.outputs.forEach(({ path }, index) => {
    // Windows and macOS usually treat names that differ only in case as the same file.
    const key = posix.normalize(path).toLowerCase();
    if (RESERVED_FILES.test(key)) {
      issues.push({
        code: "LAM_E_NAME_RESERVED",
        severity: "error",
        message: `${path} cannot be used for variables`,
        path: ["env", "outputs", index, "path"],
      });
    }
    if (outputPaths.has(key)) {
      issues.push({
        code: "LAM_E_NAME_DUPLICATE",
        severity: "error",
        message: `two outputs write to ${path}`,
        path: ["env", "outputs", index, "path"],
      });
    }
    outputPaths.add(key);
  });

  const variables = new Map<string, string>();
  for (const [name, value] of Object.entries(project.env.vars)) {
    const path = ["env", "vars", name];
    const other = variables.get(name.toLowerCase());
    if (other !== undefined) {
      issues.push({
        code: "LAM_E_ENV_COLLISION",
        severity: "error",
        message: `variable \`${name}\` differs from \`${other}\` only in case`,
        hint: "rename one of the two",
        path,
        at: "key",
      });
    }
    variables.set(name.toLowerCase(), name);
    if (typeof value === "string") issues.push(...checkVariable(value, path, instances));
  }
  return issues;
}

function checkVariable(text: string, path: DataPath, instances: readonly string[]): Issue[] {
  const issues: Issue[] = [];
  const add = (message: string, hint: string): void => {
    issues.push({ code: "LAM_E_REFERENCE_UNKNOWN", severity: "error", message, hint, path });
  };
  try {
    for (const { alternatives, filters } of expressionsIn(text)) {
      filters.forEach(checkFilter);
      for (const operand of alternatives) {
        if (operand.type !== "path") continue;
        const [root, name, field, key] = operand.path;
        const reference = formatReference(operand.path);
        if (!VAR_ROOTS.includes(String(root))) {
          issues.push(issueFrom(unknownRoot(String(root), VAR_ROOTS), path));
        } else if (root === "env") {
          if (typeof name !== "string" || field !== undefined) {
            add(`\`${reference}\` is not a host variable`, "use env.<NAME>");
          }
        } else if (typeof name !== "string" || !instances.includes(name)) {
          add(
            `\`${reference}\` refers to an unknown instance`,
            suggestionHint(String(name ?? ""), instances, "instances"),
          );
        } else if (field !== "outputs" || typeof key !== "string") {
          add(`\`${reference}\` is not an output`, "use assets.<instance>.outputs.<key>");
        }
      }
    }
  } catch (error) {
    issues.push(issueFrom(error, path));
  }
  return issues;
}

/**
 * Checks on lam.yaml that need the manifests of its instances: parameters, port pins, seed
 * sources, requirements and outputs. Instances without a manifest in the map are skipped.
 */
export function checkProjectAssets(
  project: ProjectFile,
  manifests: ReadonlyMap<string, AssetManifest>,
): Issue[] {
  const issues: Issue[] = [];
  const checkKeys = (
    given: Readonly<Record<string, unknown>> | undefined,
    valid: readonly string[],
    base: DataPath,
    what: string,
  ): void => {
    for (const key of Object.keys(given ?? {})) {
      if (valid.includes(key)) continue;
      issues.push({
        code: "LAM_E_REFERENCE_UNKNOWN",
        severity: "error",
        message: `the asset has no ${what} named \`${key}\``,
        hint: suggestionHint(key, valid, `${what}s`),
        path: [...base, key],
        at: "key",
      });
    }
  };

  for (const [name, instance] of Object.entries(project.assets)) {
    const spec = manifests.get(name)?.spec;
    if (!spec) continue;
    const base = ["assets", name];
    issues.push(...validateParameters(spec.parameters, instance.with, [...base, "with"]).issues);
    const ports = Object.values(spec.services).flatMap((service) =>
      service.ports.map((port) => port.name),
    );
    checkKeys(instance.ports, ports, [...base, "ports"], "port");
    const sources = Object.keys(spec.data.seed?.accepts ?? {});
    checkKeys(instance.seed, sources, [...base, "seed"], "seed source");
    const requirements = instance.with[REQUIRES_KEY];
    checkKeys(
      isRecord(requirements) ? requirements : undefined,
      spec.requires.map((requirement) => requirement.as),
      [...base, "with", REQUIRES_KEY],
      "requirement",
    );
  }

  for (const [variable, value] of Object.entries(project.env.vars)) {
    if (typeof value !== "string") continue;
    for (const [root, instance, , key] of variableReferences(value)) {
      const outputs = manifests.get(String(instance))?.spec.outputs;
      if (root !== "assets" || !outputs || Object.hasOwn(outputs, String(key))) continue;
      issues.push({
        code: "LAM_E_REFERENCE_UNKNOWN",
        severity: "error",
        message: `instance \`${instance}\` has no output named \`${key}\``,
        hint: suggestionHint(String(key), Object.keys(outputs), "outputs"),
        path: ["env", "vars", variable],
      });
    }
  }
  return issues;
}

/** References in a variable. Malformed ones are already reported by checkProject. */
function variableReferences(text: string): (string | number)[][] {
  try {
    return expressionsIn(text).flatMap(({ alternatives }) =>
      alternatives.flatMap((operand) => (operand.type === "path" ? [operand.path] : [])),
    );
  } catch (error) {
    issueFrom(error, []);
    return [];
  }
}

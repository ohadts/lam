import { unknownRoot } from "../interpolation/evaluate.js";
import { checkFilter } from "../interpolation/filters.js";
import { type PathSegment, formatReference } from "../interpolation/parser.js";
import { expressionsIn, stringsIn } from "../interpolation/references.js";
import type { Issue } from "../issues.js";
import { definitionAt } from "../params/parameters.js";
import type { AssetSpec } from "../schema/asset-manifest.js";
import { issueFrom } from "../schema/parse.js";
import { type DataPath, getIn, isRecord, keysIn } from "../util/data.js";
import { suggestionHint } from "../util/suggest.js";

const ROOTS = [
  "params",
  "ports",
  "service",
  "outputs",
  "requires",
  "instance",
  "project",
  "lam",
] as const;

/** Parts of the spec that are taken literally. */
const LITERAL_FIELDS = new Set([
  "versionParam",
  "platforms",
  "eula",
  "dockerMemory",
  "exports",
  "parameters",
  "requires",
  "generator",
]);

/** The strings of a manifest in which `${…}` is evaluated, with their location in the file. */
export function interpolatedStrings(spec: AssetSpec): [DataPath, string][] {
  return Object.entries(spec)
    .filter(([field]) => !LITERAL_FIELDS.has(field))
    .flatMap(([field, value]) => [...stringsIn(value, ["spec", field])])
    .filter(([path]) => {
      if (path[1] === "data" && path[3] === "accepts") return false;
      return !(
        path[1] === "services" &&
        path[3] === "files" &&
        ["source", "generated", "openapi"].includes(String(path[5]))
      );
    });
}

function portNames(raw: unknown, service: string): string[] {
  const ports = getIn(raw, ["spec", "services", service, "ports"]);
  if (!Array.isArray(ports)) return [];
  return ports.flatMap((port: unknown) =>
    isRecord(port) && typeof port.name === "string" ? [port.name] : [],
  );
}

/** Names of the requirement aliases, read from the raw data. */
function aliases(raw: unknown): string[] {
  const requires = getIn(raw, ["spec", "requires"]);
  if (!Array.isArray(requires)) return [];
  return requires.flatMap((entry: unknown) =>
    isRecord(entry) && typeof entry.as === "string" ? [entry.as] : [],
  );
}

/**
 * Check that every `${…}` refers to something declared. Names are looked up in the raw data, so
 * that an entry with an unrelated error still counts as declared.
 */
export function checkManifestReferences(spec: AssetSpec, raw: unknown): Issue[] {
  const services = keysIn(raw, ["spec", "services"]);

  const problem = (
    path: readonly PathSegment[],
    location: DataPath,
  ): { message: string; hint?: string } | undefined => {
    const [root, name, ...rest] = path;
    const text = formatReference(path);
    const oneOf = (value: PathSegment | undefined, names: string[], what: string) =>
      names.includes(String(value))
        ? undefined
        : {
            message: `\`${text}\` refers to an undeclared ${what}`,
            hint: suggestionHint(String(value ?? ""), names, `${what}s`),
          };
    const endpoint = (parts: readonly PathSegment[], ports: string[] | undefined) => {
      const [field, port, ...extra] = parts;
      if (field === "host" && port === undefined) return undefined;
      if (
        ["ports", "hostPorts"].includes(String(field)) &&
        port !== undefined &&
        extra.length === 0
      ) {
        return ports && oneOf(port, ports, "port");
      }
      return { message: `\`${text}\` must end in .host, .ports.<name> or .hostPorts.<name>` };
    };
    const exactly = (names: string[]) =>
      rest.length === 0 && names.includes(String(name))
        ? undefined
        : {
            message: `\`${text}\` does not exist`,
            hint: `available: ${names.map((item) => `${root}.${item}`).join(", ")}`,
          };

    switch (root) {
      case "params": {
        const unknown = oneOf(name, keysIn(raw, ["spec", "parameters"]), "parameter");
        if (unknown || !Object.hasOwn(spec.parameters, String(name))) return unknown;
        return definitionAt(spec.parameters, path.slice(1)) === undefined
          ? { message: `\`${text}\` does not exist in the declared type of \`${name}\`` }
          : undefined;
      }
      case "ports":
        return oneOf(
          name,
          services.flatMap((service) => portNames(raw, service)),
          "port",
        );
      case "service":
        return oneOf(name, services, "service") ?? endpoint(rest, portNames(raw, String(name)));
      case "outputs":
        return oneOf(name, keysIn(raw, ["spec", "outputs"]), "output");
      case "requires": {
        const unknown = oneOf(name, aliases(raw), "requirement");
        if (unknown) return unknown;
        const [field, item, ...parts] = rest;
        if (item !== undefined && field === "outputs") return undefined;
        if (item !== undefined && field === "service") return endpoint(parts, undefined);
        return {
          message: `\`${text}\` must continue with .outputs.<name> or .service.<name>`,
        };
      }
      case "seed":
        if (location[2] !== "seed") return { message: "`seed` is only available in data.seed.run" };
        return oneOf(name, keysIn(raw, ["spec", "data", "seed", "accepts"]), "seed source");
      case "instance":
        return exactly(["name"]);
      case "project":
        return exactly(["name", "dir"]);
      case "lam":
        return exactly(["generatedDir", "mocksDir"]);
      default:
        return undefined;
    }
  };

  const issues: Issue[] = [];
  for (const [location, text] of interpolatedStrings(spec)) {
    try {
      for (const { alternatives, filters } of expressionsIn(text)) {
        filters.forEach(checkFilter);
        for (const operand of alternatives) {
          if (operand.type !== "path") continue;
          const root = String(operand.path[0]);
          if (root === "assets" || root === "env") {
            issues.push({
              ...issueFrom(unknownRoot(root, ROOTS), location),
              message: `\`${root}\` is only available in lam.yaml`,
              hint:
                root === "assets"
                  ? "declare the other asset under requires and use requires.<alias>"
                  : "declare a parameter and use params.<name>",
            });
            continue;
          }
          if (root !== "seed" && !(ROOTS as readonly string[]).includes(root)) {
            issues.push(issueFrom(unknownRoot(root, ROOTS), location));
            continue;
          }
          const found = problem(operand.path, location);
          if (found) {
            issues.push({
              code: "LAM_E_REFERENCE_UNKNOWN",
              severity: "error",
              path: location,
              ...found,
            });
          }
        }
      }
    } catch (error) {
      issues.push(issueFrom(error, location));
    }
  }
  return issues;
}

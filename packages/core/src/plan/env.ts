import { LamError } from "../errors/lam-error.js";
import { type Evaluated, type Scope, evaluate } from "../interpolation/evaluate.js";
import { referencesIn } from "../interpolation/references.js";
import type { AssetSpec } from "../schema/asset-manifest.js";
import { envNameOf, variableName } from "../schema/common.js";
import type { EnvFormat, ProjectFile } from "../schema/project-file.js";
import { getIn } from "../util/data.js";
import type { PlannedEnv, PlannedVariable } from "./plan.js";

const BLOCKS = {
  dotenv: "dotenv",
  shell: "shell",
  json: "json",
  "spring-properties": "spring",
  "spring-yaml": "spring",
  "dotnet-json": "dotnet",
} as const satisfies Record<EnvFormat, keyof AssetSpec["env"]>;

export interface EnvSource {
  name: string;
  spec: AssetSpec;
  /** Host view of the instance, including its outputs. */
  scope: Scope;
  outputs: Readonly<Record<string, Evaluated>>;
}

/**
 * Assemble the variables of the application (specs/03 §1, §5). `sources` are the selected
 * instances; `hostEnv` supplies `${env.NAME}`.
 */
export function assembleEnv(
  project: ProjectFile,
  given: readonly EnvSource[],
  hostEnv: Readonly<Record<string, string | undefined>>,
  extraFormats: readonly EnvFormat[] = [],
): PlannedEnv {
  // The same instances give the same result, whichever of them a command was about.
  const order = Object.keys(project.assets);
  const sources = given.toSorted((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  const { include, prefix, vars, outputs } = project.env;
  const exported = sources.filter(({ name }) => include?.includes(name) ?? true);
  const { values, omitted } = explicitVariables(vars, sources, hostEnv);
  const formats: PlannedEnv["formats"] = {};
  const used = ["dotenv" as const, ...outputs.map(({ format }) => format), ...extraFormats];
  for (const format of new Set<EnvFormat>(used)) {
    const variables = automaticVariables(exported, format, prefix);
    for (const [name, value] of Object.entries(values)) {
      variables.delete(name.toLowerCase());
      variables.set(name.toLowerCase(), [name, value]);
    }
    formats[format] = Object.fromEntries(variables.values());
  }
  return { formats, omitted };
}

type Variables = Map<string, [name: string, value: PlannedVariable]>;

function automaticVariables(
  sources: readonly EnvSource[],
  format: EnvFormat,
  prefixes: Readonly<Record<string, string>>,
): Variables {
  // Keyed in lower case: Windows does not distinguish the case of variable names.
  const variables: Variables = new Map();
  const collisions: { variable: string; owners: [string, string] }[] = [];
  for (const { name: instance, spec, scope } of sources) {
    const block = spec.env[BLOCKS[format]] ?? spec.env.common ?? {};
    for (const [plain, template] of Object.entries(block)) {
      const name = `${prefixes[instance] ?? ""}${variableName(plain, instance)}`;
      const other = variables.get(name.toLowerCase());
      if (other) {
        collisions.push({ variable: name, owners: [other[1].instance!, instance] });
        continue;
      }
      const value =
        typeof template === "string"
          ? evaluate(template, scope)
          : { value: template, secret: false };
      variables.set(name.toLowerCase(), [name, { ...value, instance }]);
    }
  }
  const [first] = collisions;
  if (first) {
    const [owner, instance] = first.owners;
    const names = [...new Set(collisions.map(({ variable }) => variable))].join(", ");
    const suggestion = `${envNameOf(instance)}_`;
    throw new LamError(
      "LAM_E_ENV_COLLISION",
      `instances \`${owner}\` and \`${instance}\` both produce ${names}`,
      { hint: `set env.prefix: { ${instance}: ${suggestion} } in lam.yaml` },
    );
  }
  return variables;
}

function explicitVariables(
  vars: ProjectFile["env"]["vars"],
  sources: readonly EnvSource[],
  hostEnv: Readonly<Record<string, string | undefined>>,
): { values: Record<string, PlannedVariable>; omitted: PlannedEnv["omitted"] } {
  const byName = new Map(sources.map((source) => [source.name, source]));
  const scope: Scope = {
    roots: ["assets", "env"],
    lookup([root, name, , key, ...rest]) {
      if (root === "env") {
        const value = hostEnv[String(name)];
        // lamctl cannot tell which variables of the host are sensitive.
        return value === undefined ? undefined : { value, secret: true };
      }
      const outputs = byName.get(String(name))?.outputs;
      if (!outputs || !Object.hasOwn(outputs, String(key))) return undefined;
      const output = outputs[String(key)]!;
      const value = getIn(output.value, rest);
      return value === undefined ? undefined : { value, secret: output.secret };
    },
  };
  const values: Record<string, PlannedVariable> = {};
  const omitted: PlannedEnv["omitted"] = [];
  for (const [variable, template] of Object.entries(vars)) {
    if (typeof template !== "string") {
      values[variable] = { value: template, secret: false };
      continue;
    }
    const missing = referencesIn(template)
      .filter(([root, name]) => root === "assets" && !byName.has(String(name)))
      .map(([, name]) => String(name));
    if (missing.length > 0) omitted.push({ variable, instances: [...new Set(missing)] });
    else values[variable] = evaluate(template, scope);
  }
  return { values, omitted };
}

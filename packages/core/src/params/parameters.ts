import { z } from "zod";
import { type Issue, fromZodIssues, hasErrors, packKeyMessages } from "../issues.js";
import type { ParameterDefinition, ParameterType } from "../schema/asset-manifest.js";
import { REQUIRES_KEY } from "../schema/project-file.js";
import { type DataPath, formatPath } from "../util/data.js";
import { suggestionHint } from "../util/suggest.js";

export type ParameterDefinitions = Readonly<Record<string, ParameterDefinition>>;

function typesOf(definition: ParameterDefinition): ParameterType[] {
  return Array.isArray(definition.type) ? definition.type : [definition.type];
}

/** Bounds and patterns, which apply to whichever type of value they concern. */
function schemaForType(type: ParameterType, definition: ParameterDefinition): z.ZodType {
  const { minimum, maximum, pattern, items, properties } = definition;
  switch (type) {
    case "string":
      return pattern === undefined
        ? z.string()
        : z.string().regex(new RegExp(pattern), `must match ${pattern}`);
    case "integer":
    case "number": {
      let schema: z.ZodNumber = type === "integer" ? z.int() : z.number();
      if (minimum !== undefined) schema = schema.min(minimum, `must be at least ${minimum}`);
      if (maximum !== undefined) schema = schema.max(maximum, `must be at most ${maximum}`);
      return schema;
    }
    case "boolean":
      return z.boolean();
    case "array":
      return z.array(items ? toZod(items) : z.unknown());
    case "object":
      return properties ? objectSchema(properties) : z.record(z.string(), z.unknown());
  }
}

function toZod(definition: ParameterDefinition): z.ZodType {
  const schemas = typesOf(definition).map((type) => schemaForType(type, definition));
  let schema: z.ZodType = schemas.length === 1 ? schemas[0]! : z.union(schemas);
  const allowed = definition.enum;
  if (allowed) {
    const texts = allowed.map((value) => JSON.stringify(value));
    schema = schema.refine(
      (value) => texts.includes(JSON.stringify(value)),
      `must be one of ${texts.join(", ")}`,
    );
  }
  // prefault: the default passes through the schema too, so nested defaults are filled in.
  if (definition.default !== undefined) return schema.prefault(definition.default);
  return definition.required ? schema : schema.optional();
}

function objectSchema(definitions: ParameterDefinitions): z.ZodType<Record<string, unknown>> {
  const shape = Object.fromEntries(
    Object.entries(definitions).map(([name, definition]) => [name, toZod(definition)]),
  );
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? packKeyMessages(
            issue.keys.map((key) => ({
              message: `unknown parameter \`${key}\``,
              hint: suggestionHint(key, Object.keys(definitions), "parameters"),
              code: "LAM_E_PARAM_UNKNOWN",
            })),
          )
        : undefined,
  });
}

/** Convert the `parameters` block of a manifest into a zod schema (specs/04 §1). */
export function parametersToZod(
  definitions: ParameterDefinitions,
): z.ZodType<Record<string, unknown>> {
  return objectSchema(definitions);
}

export interface ParameterResult {
  /** Values with defaults applied. Undefined when there are errors. */
  values: Record<string, unknown> | undefined;
  issues: Issue[];
}

/** Validate the `with:` block of an instance. `base` is where that block is in the file. */
export function validateParameters(
  definitions: ParameterDefinitions,
  given: Readonly<Record<string, unknown>>,
  base: DataPath = [],
): ParameterResult {
  const input = Object.fromEntries(Object.entries(given).filter(([key]) => key !== REQUIRES_KEY));
  const result = parametersToZod(definitions).safeParse(input);
  if (result.success) return { values: result.data, issues: [] };
  const issues = fromZodIssues(result.error.issues).map((issue): Issue => {
    const name = formatPath(issue.path);
    const path = [...base, ...issue.path];
    if (issue.code === "LAM_E_PARAM_UNKNOWN") return { ...issue, path };
    if (issue.message.startsWith("required field")) {
      return {
        ...issue,
        path,
        code: "LAM_E_PARAM_REQUIRED",
        message: `parameter \`${name}\` is required`,
      };
    }
    // Versions such as 16 or 8.4 are the usual victims of YAML's number syntax.
    const unquoted = /expected string, received (number|boolean)/.test(issue.message);
    return {
      ...issue,
      path,
      code: "LAM_E_PARAM_INVALID",
      message: `parameter \`${name}\`: ${issue.message}`,
      ...(unquoted ? { hint: "put the value in quotes" } : {}),
    };
  });
  return { values: hasErrors(issues) ? undefined : result.data, issues };
}

/**
 * Follow a path into parameter definitions. Returns `undefined` when the path cannot exist and
 * `"any"` when the definitions do not say what is there.
 */
export function definitionAt(
  definitions: ParameterDefinitions,
  path: DataPath,
): ParameterDefinition | "any" | undefined {
  const [name, ...rest] = path;
  if (typeof name !== "string" || !Object.hasOwn(definitions, name)) return undefined;
  let definition = definitions[name]!;
  for (const segment of rest) {
    const types = typesOf(definition);
    let next: ParameterDefinition | "any" | undefined;
    if (typeof segment === "number") {
      if (types.includes("array")) next = definition.items ?? "any";
    } else if (types.includes("object")) {
      const { properties } = definition;
      if (!properties) next = "any";
      else if (Object.hasOwn(properties, segment)) next = properties[segment];
    }
    if (next === undefined || next === "any") return next;
    definition = next;
  }
  return definition;
}

function containsSecret(definition: ParameterDefinition): boolean {
  return (
    definition.secret === true ||
    (definition.items !== undefined && containsSecret(definition.items)) ||
    Object.values(definition.properties ?? {}).some(containsSecret)
  );
}

/** Whether the value at a path is, contains or belongs to a secret parameter. */
export function isSecretParameter(definitions: ParameterDefinitions, path: DataPath): boolean {
  for (let length = 1; length < path.length; length++) {
    const parent = definitionAt(definitions, path.slice(0, length));
    if (typeof parent === "object" && parent.secret) return true;
  }
  const definition = definitionAt(definitions, path);
  return typeof definition === "object" && containsSecret(definition);
}

/** Check that the definitions themselves make sense, including their defaults. */
export function checkParameterDefinitions(
  definitions: ParameterDefinitions,
  base: DataPath,
): Issue[] {
  return Object.entries(definitions).flatMap(([name, definition]) =>
    checkDefinition(name, definition, [...base, name]),
  );
}

function checkDefinition(name: string, definition: ParameterDefinition, path: DataPath): Issue[] {
  const { minimum, maximum, items, properties } = definition;
  const issues: Issue[] = [];
  const add = (message: string, field: string, hint?: string): void => {
    issues.push({
      code: "LAM_E_PARAM_INVALID",
      severity: "error",
      message: `parameter \`${name}\`: ${message}`,
      path: [...path, field],
      ...(hint === undefined ? {} : { hint }),
    });
  };
  if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
    add("minimum is above maximum", "minimum");
  }
  const withoutEnum = toZod({ ...definition, enum: undefined, default: undefined, required: true });
  const wrong = definition.enum?.find((value) => !withoutEnum.safeParse(value).success);
  if (wrong !== undefined) {
    add(`enum value ${JSON.stringify(wrong)} does not fit the declared type`, "enum");
  } else if (definition.default !== undefined) {
    const schema = toZod({ ...definition, default: undefined, required: true });
    const result = schema.safeParse(definition.default);
    if (!result.success) {
      const [first] = fromZodIssues(result.error.issues);
      add(`the default is not valid: ${first?.message}`, "default", "correct the default value");
    }
  }
  if (items) issues.push(...checkDefinition(`${name}[]`, items, [...path, "items"]));
  if (properties) issues.push(...checkParameterDefinitions(properties, [...path, "properties"]));
  return issues;
}

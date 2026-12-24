import type { z } from "zod";
import { LamError } from "../errors/lam-error.js";
import { type Issue, type LocatedIssue, fromZodIssues, hasErrors } from "../issues.js";
import { FILE_KINDS, type FileKind, migrate } from "../migrate/migrate.js";
import { type DataPath, clonePlain, getIn, isRecord, setOwn } from "../util/data.js";
import type { YamlFile } from "../yaml/yaml-file.js";

export interface StructuralResult<Model> {
  /** Set only when the file has no errors. */
  model: Model | undefined;
  /** What is left after dropping invalid parts. Lets semantic checks run on a broken file. */
  partial: Model | undefined;
  /** The data as written, for looking up names that `partial` may have lost. */
  raw: unknown;
  issues: LocatedIssue[];
}

/** Check a parsed file against its schema, collecting every issue. */
export function parseStructure<Schema extends z.ZodType>(
  file: YamlFile,
  kind: FileKind,
  schema: Schema,
  placeholders: Record<string, unknown> = {},
): StructuralResult<z.output<Schema>> {
  const issues = file.syntaxIssues();
  const failed = { model: undefined, partial: undefined, raw: undefined };
  if (issues.some((issue) => issue.code === "LAM_E_YAML_SYNTAX")) return { ...failed, issues };

  let raw: unknown;
  try {
    raw = file.toData();
    const { field } = FILE_KINDS[kind];
    const version = getIn(raw, [field]);
    if (typeof version === "string" || typeof version === "number") {
      try {
        raw = migrate(kind, version, raw);
      } catch (error) {
        // The rest of the file follows rules we do not know, so do not report more about it.
        return { ...failed, issues: [...issues, file.locate(issueFrom(error, [field]))] };
      }
    }
  } catch (error) {
    return { ...failed, issues: [...issues, file.locate(issueFrom(error, []))] };
  }

  const result = schema.safeParse(raw);
  if (result.success) {
    const model = hasErrors(issues) ? undefined : result.data;
    return { model, partial: result.data, raw, issues };
  }
  for (const issue of fromZodIssues(result.error.issues)) issues.push(file.locate(issue));
  return { model: undefined, partial: salvage(schema, raw, placeholders), raw, issues };
}

/** Turn a LamError into an issue at a path. Other errors are bugs and are rethrown. */
export function issueFrom(error: unknown, path: DataPath): Issue {
  if (!(error instanceof LamError)) throw error;
  const { code, message, hint } = error;
  return { code, severity: "error", message, hint, path };
}

/**
 * Remove the parts of the data the schema rejects until the rest is valid. List items are never
 * removed on their own, because that would shift the positions of the ones after them.
 */
function salvage<Schema extends z.ZodType>(
  schema: Schema,
  raw: unknown,
  placeholders: Record<string, unknown>,
): z.output<Schema> | undefined {
  if (!isRecord(raw)) return undefined;
  const data = clonePlain(raw) as Record<string, unknown>;
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = schema.safeParse(data);
    if (result.success) return result.data;
    for (const issue of result.error.issues) {
      const path = issue.path as (string | number)[];
      if (issue.code === "unrecognized_keys") {
        for (const key of issue.keys) removeAt(data, [...path, key], placeholders);
      } else removeAt(data, path, placeholders);
    }
  }
  return undefined;
}

function removeAt(
  data: Record<string, unknown>,
  path: DataPath,
  placeholders: Record<string, unknown>,
): void {
  const last = path.at(-1);
  if (last === undefined) return;
  const parent = getIn(data, path.slice(0, -1));
  if (path.length === 1) {
    const key = String(last);
    // A second failure of the same field means the placeholder does not fit either.
    if (Object.hasOwn(placeholders, key) && data[key] !== placeholders[key]) {
      setOwn(data, key, clonePlain(placeholders[key]));
    } else delete data[key];
  } else if (isRecord(parent) && Object.hasOwn(parent, last)) delete parent[last];
  // The entry is missing (a required field) or a list item: drop what contains it.
  else removeAt(data, path.slice(0, -1), placeholders);
}

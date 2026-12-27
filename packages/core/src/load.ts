import { readFile } from "node:fs/promises";
import type { z } from "zod";
import { LamError } from "./errors/lam-error.js";
import { type Issue, type LocatedIssue, hasErrors } from "./issues.js";
import { checkManifest } from "./manifest/check.js";
import type { FileKind } from "./migrate/migrate.js";
import { checkProject } from "./project/check.js";
import { ASSET_API_VERSION, type AssetManifest } from "./schema/asset-manifest.js";
import { FILE_SCHEMAS } from "./schema/files.js";
import { parseStructure } from "./schema/parse.js";
import type { ProjectFile } from "./schema/project-file.js";
import { retryTransient } from "./util/atomic.js";
import { YamlFile } from "./yaml/yaml-file.js";

export interface LoadedFile<Model> {
  /** The parsed document, for locating issues and for editing. */
  doc: YamlFile;
  /** The validated content with defaults applied. Undefined when there are errors. */
  model: Model | undefined;
  /** Every problem found, in file order. */
  issues: LocatedIssue[];
}

type SchemaOf<Kind extends FileKind> = (typeof FILE_SCHEMAS)[Kind];

interface Options<Model> {
  placeholders?: Record<string, unknown>;
  check?: (partial: Model, raw: unknown) => Issue[];
}

function parseFile<Model>(
  kind: FileKind,
  schema: z.ZodType<Model>,
  text: string,
  path: string,
  { placeholders, check }: Options<Model> = {},
): LoadedFile<Model> {
  const doc = new YamlFile(path, text);
  const { model, partial, raw, issues } = parseStructure(doc, kind, schema, placeholders);
  if (check && partial !== undefined) {
    for (const issue of check(partial, raw)) issues.push(doc.locate(issue));
  }
  issues.sort((a, b) => a.line - b.line || a.col - b.col);
  return { doc, model: hasErrors(issues) ? undefined : model, issues };
}

async function readText(path: string, missing: LamError): Promise<string> {
  try {
    return await retryTransient(() => readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw missing;
    throw new LamError("LAM_E_FILE_UNREADABLE", `cannot read ${path}`, { cause: error });
  }
}

/** Parse and validate the text of a lam.yaml. */
export function parseProjectFile(text: string, path = "lam.yaml"): LoadedFile<ProjectFile> {
  return parseFile("project", FILE_SCHEMAS.project, text, path, {
    placeholders: { lamVersion: 1, name: "project" },
    check: checkProject,
  });
}

/** Read lam.yaml. Validation problems are returned; only an unreadable file throws. */
export async function loadProjectFile(path: string): Promise<LoadedFile<ProjectFile>> {
  const missing = new LamError("LAM_E_PROJECT_NOT_FOUND", `${path} does not exist`);
  return parseProjectFile(await readText(path, missing), path);
}

/** Parse and validate the text of an asset manifest. Never runs its generator. */
export function parseAssetManifest(text: string, path: string): LoadedFile<AssetManifest> {
  return parseFile("asset", FILE_SCHEMAS.asset, text, path, {
    placeholders: {
      apiVersion: ASSET_API_VERSION,
      kind: "Asset",
      metadata: { name: "asset", version: "0.0.0" },
    },
    check: checkManifest,
  });
}

/** Read an asset manifest. Validation problems are returned; only an unreadable file throws. */
export async function loadAssetManifest(path: string): Promise<LoadedFile<AssetManifest>> {
  const missing = new LamError("LAM_E_FILE_UNREADABLE", `${path} does not exist`);
  return parseAssetManifest(await readText(path, missing), path);
}

/** Parse one of the files lamctl writes itself. JSON is read as YAML, which contains it. */
export function parseMachineFile<Kind extends Exclude<FileKind, "project" | "asset">>(
  kind: Kind,
  text: string,
  path: string,
): LoadedFile<z.output<SchemaOf<Kind>>> {
  const schema = FILE_SCHEMAS[kind] as unknown as z.ZodType<z.output<SchemaOf<Kind>>>;
  return parseFile(kind, schema, text, path);
}

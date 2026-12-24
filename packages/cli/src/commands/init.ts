import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { LamError, parseProjectFile, pathKind, readTextIfExists, writeFileAtomic } from "@lam/core";
import { type Context, lamYamlPath, requireValid } from "../context.js";

const IGNORED = [".lam/", ".env.lam"];
const ATTRIBUTES = ["lam/** text eol=lf"];

/** Folder name as a project name: lower case, with hyphens for everything unusual. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 63)
    .replace(/^-+|-+$/g, "");
  return slug || "project";
}

export async function init(
  { cwd, reporter }: Context,
  options: { name?: string; force?: boolean },
): Promise<void> {
  const path = lamYamlPath(cwd);
  if (!options.force && (await pathKind(path)) !== undefined) {
    throw new LamError("LAM_E_PROJECT_EXISTS", `${path} already exists`);
  }
  const name = options.name ?? slugify(basename(cwd));
  const text = `lamVersion: 1
name: ${JSON.stringify(name).replace(/^"([a-z][a-z0-9-]*)"$/, "$1")}

env:
  outputs:
    - format: dotenv
      path: .env.lam
`;
  requireValid(parseProjectFile(text, "lam.yaml"));

  await mkdir(join(cwd, "lam"), { recursive: true });
  await appendLines(join(cwd, ".gitignore"), IGNORED);
  await appendLines(join(cwd, ".gitattributes"), ATTRIBUTES);
  // Last, so that an interrupted init can simply be repeated.
  await writeFileAtomic(path, text);
  reporter.success(`created lam.yaml for project ${name}`);
  reporter.result(
    { project: { name, dir: cwd } },
    "Add your first asset with  lam install postgres",
  );
}

/** Add lines a file does not have yet, keeping its content and line endings. */
async function appendLines(path: string, lines: readonly string[]): Promise<void> {
  const text = (await readTextIfExists(path)) ?? "";
  const normalize = (line: string): string => line.trim().replace(/^\/|\/$/g, "");
  const present = new Set(text.split("\n").map(normalize));
  const missing = lines.filter((line) => !present.has(normalize(line)));
  if (missing.length === 0) return;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const separator = text === "" || text.endsWith("\n") ? "" : eol;
  await writeFileAtomic(path, text + separator + missing.map((line) => line + eol).join(""));
}

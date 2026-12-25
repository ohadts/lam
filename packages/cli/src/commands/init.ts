import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { LamError, parseProjectFile, pathKind, writeFileAtomic } from "@lam/core";
import { type Context, lamYamlPath, requireValid } from "../context.js";
import { appendLines } from "../env-files.js";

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

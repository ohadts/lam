import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, join, posix, relative } from "node:path";
import { LamError } from "../errors/lam-error.js";
import type { PlannedEnv } from "../plan/plan.js";
import type { EnvFormat, ProjectFile } from "../schema/project-file.js";
import { digestBytes } from "../util/digest.js";
import { canonicalPath, pathKind, readTextIfExists } from "../util/files.js";
import { type EnvValues, GENERATED_HEADER, renderEnv } from "./render.js";
import { shellOfFile } from "./shell.js";

/** A file of `env.outputs`. The content holds real secrets. */
export interface EnvFile {
  /** Relative to the project, with forward slashes. */
  path: string;
  format: EnvFormat;
  content: string;
}

export function envValues(env: PlannedEnv, format: EnvFormat): EnvValues {
  return Object.fromEntries(
    Object.entries(env.formats[format] ?? {}).map(([name, { value }]) => [name, value]),
  );
}

export function renderEnvFiles(project: ProjectFile, env: PlannedEnv): EnvFile[] {
  return project.env.outputs.map(({ format, path }) => ({
    path: posix.normalize(path),
    format,
    content: renderEnv(format, envValues(env, format), { shell: shellOfFile(path) }),
  }));
}

export interface EnvFileState {
  action: "create" | "update" | "unchanged";
  /** Whether lamctl wrote what is there now, so that it may be replaced. */
  owned: boolean;
}

/** Compare a file with what it should contain. `digest` is that of lamctl's last version. */
export async function inspectEnvFile(
  projectDir: string,
  { path, content }: EnvFile,
  digest: string | undefined,
): Promise<EnvFileState> {
  const target = join(projectDir, path);
  await assertContained(projectDir, target, path);
  if ((await pathKind(target)) === "directory") {
    throw new LamError("LAM_E_FILE_UNREADABLE", `cannot write ${path}: it is a folder`, {
      hint: "change env.outputs in lam.yaml",
    });
  }
  const current = await readTextIfExists(target);
  if (current === undefined) return { action: "create", owned: true };
  if (current === content) return { action: "unchanged", owned: true };
  const owned = current.startsWith(GENERATED_HEADER) || digestBytes(current) === digest;
  return { action: "update", owned };
}

/** Links must not lead a file with credentials out of the project (specs/06 §6). */
async function assertContained(projectDir: string, target: string, path: string): Promise<void> {
  let existing = target;
  while (!(await lstat(existing).catch(() => undefined))) existing = dirname(existing);
  const inside = relative(await canonicalPath(projectDir), await canonicalPath(existing));
  const dangling = (await pathKind(existing)) === undefined;
  if (dangling || inside.startsWith("..") || isAbsolute(inside)) {
    throw new LamError("LAM_E_PATH_ESCAPE", `${path} is a link out of the project`, {
      hint: "change env.outputs in lam.yaml",
    });
  }
}

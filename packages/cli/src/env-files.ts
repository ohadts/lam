import { dirname, join } from "node:path";
import {
  type EnvFile,
  type EnvFileState,
  LamError,
  type PlannedEnv,
  type StateFile,
  digestBytes,
  inspectEnvFile,
  readTextIfExists,
  renderEnvFiles,
  removeAbandoned,
  writeFileAtomic,
} from "@lam/core";
import type { Context, Project } from "./context.js";
import { isIgnored, isTracked } from "./run/git.js";

/** A file of `env.outputs` and what has to happen to it. */
export interface EnvFileChange extends EnvFileState {
  file: EnvFile;
  /** Under version control, where credentials do not belong. */
  tracked: boolean;
}

/** Compare the files of the application with the variables they should contain. */
export function planEnvFiles(
  { dir, model }: Project,
  env: PlannedEnv,
  state: StateFile,
): Promise<EnvFileChange[]> {
  return Promise.all(
    renderEnvFiles(model, env).map(async (file): Promise<EnvFileChange> => {
      const found = await inspectEnvFile(dir, file, state.envFiles[file.path]?.digest);
      const tracked = found.action !== "unchanged" && (await isTracked(dir, file.path));
      return { file, ...found, tracked };
    }),
  );
}

/** What a user may see of the files. */
export const describeEnvFiles = (changes: readonly EnvFileChange[]) =>
  changes.map(({ file: { path, format }, action }) => ({ path, format, action }));

/** Why a file must not be written without consent, or undefined when it may be. */
export function envFileConflict({ file, owned, tracked }: EnvFileChange): LamError | undefined {
  const { path } = file;
  if (tracked) {
    return new LamError(
      "LAM_E_CONFIRMATION_REQUIRED",
      `${path} is under version control, but lamctl would write credentials into it`,
      { hint: `run git rm --cached ${path} and commit that, or pass --yes to write it anyway` },
    );
  }
  if (owned) return undefined;
  return new LamError(
    "LAM_E_CONFIRMATION_REQUIRED",
    `${path} exists and was not written by lamctl`,
    {
      hint: "move it away or change env.outputs in lam.yaml, or pass --yes to replace it",
    },
  );
}

/** Get consent for every conflict before anything changes. `approved` collects the answers. */
export async function approveEnvFiles(
  { flags, services }: Context,
  changes: readonly EnvFileChange[],
  approved = new Set<string>(),
): Promise<void> {
  for (const change of changes) {
    const { path } = change.file;
    const conflict = approved.has(path) ? undefined : envFileConflict(change);
    if (!conflict) continue;
    if (!flags.yes) {
      if (!services.ask || flags.json) throw conflict;
      const answer = await services.ask(`${conflict.message}\nReplace it? [y/N] `);
      if (!/^y(es)?$/i.test(answer.trim())) throw conflict;
    }
    approved.add(path);
  }
}

/**
 * Write the files that differ, after making sure that Git ignores them. Records them in `state`,
 * which the caller saves when this returns true.
 */
export async function writeEnvFiles(
  { reporter }: Context,
  { dir }: Project,
  files: readonly EnvFile[],
  state: StateFile,
): Promise<boolean> {
  let recorded = false;
  for (const file of files) {
    const { path, content } = file;
    const digest = digestBytes(content);
    if ((await inspectEnvFile(dir, file, undefined)).action !== "unchanged") {
      // Without a repository the entry is still useful, once there is one.
      if (!(await isIgnored(dir, path))) {
        await appendLines(join(dir, ".gitignore"), [`/${path.replace(/[*?[\]]| $/g, "\\$&")}`]);
      }
      await removeAbandoned(dirname(join(dir, path)));
      await writeFileAtomic(join(dir, path), content, { mode: 0o600 });
      reporter.success(`wrote ${path}`);
    }
    if (state.envFiles[path]?.digest !== digest) {
      state.envFiles[path] = { digest };
      recorded = true;
    }
  }
  return recorded;
}

/** Add lines a file does not have yet, keeping its content and line endings. */
export async function appendLines(path: string, lines: readonly string[]): Promise<void> {
  const text = (await readTextIfExists(path)) ?? "";
  const normalize = (line: string): string => line.trim().replace(/^\/|\/$/g, "");
  const present = new Set(text.split("\n").map(normalize));
  const missing = lines.filter((line) => !present.has(normalize(line)));
  if (missing.length === 0) return;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const separator = text === "" || text.endsWith("\n") ? "" : eol;
  await writeFileAtomic(path, text + separator + missing.map((line) => line + eol).join(""));
}

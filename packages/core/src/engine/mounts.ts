import { mkdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { LamError } from "../errors/lam-error.js";
import type { Plan } from "../plan/plan.js";
import { canonicalPath, pathKind } from "../util/files.js";
import { plannedServices } from "./reconcile.js";

/**
 * Check that everything mounted from the project exists and does not lead out of it. With
 * `create`, folders the manifest marks for that are created; otherwise they may be missing.
 */
export async function checkMounts(plan: Plan, { create = false } = {}): Promise<void> {
  const root = await canonicalPath(plan.project.dir);
  for (const { key, mounts } of plannedServices(plan)) {
    for (const { source, create: wanted } of mounts) {
      const path = join(plan.project.dir, source);
      if (wanted) {
        const kind = await pathKind(path);
        if (kind === "file") {
          throw new LamError("LAM_E_FILE_UNREADABLE", `${key}: ${source} is not a folder`);
        }
        if (kind === undefined) {
          await assertInside(root, await existingParent(path), key, source);
          if (create) await mkdir(path, { recursive: true });
          continue;
        }
      }
      if ((await pathKind(path)) === undefined) {
        throw new LamError("LAM_E_FILE_UNREADABLE", `${key}: ${source} does not exist`, {
          hint: "create it, or change the parameter that names it",
        });
      }
      await assertInside(root, path, key, source);
    }
  }
}

/** The path itself, or the closest folder above it that exists. */
async function existingParent(path: string): Promise<string> {
  return (await pathKind(path)) === undefined ? existingParent(dirname(path)) : path;
}

async function assertInside(
  root: string,
  path: string,
  key: string,
  source: string,
): Promise<void> {
  const inside = relative(root, await canonicalPath(path));
  if (inside.startsWith("..") || isAbsolute(inside)) {
    throw new LamError("LAM_E_PATH_ESCAPE", `${key}: ${source} is a link out of the project`);
  }
}

import { isAbsolute, join, relative } from "node:path";
import { LamError } from "../errors/lam-error.js";
import type { Plan } from "../plan/plan.js";
import { canonicalPath, pathKind } from "../util/files.js";
import { plannedServices } from "./reconcile.js";

/** Check that everything mounted from the project exists and does not lead out of it. */
export async function checkMounts(plan: Plan): Promise<void> {
  const root = await canonicalPath(plan.project.dir);
  for (const { key, mounts } of plannedServices(plan)) {
    for (const { source } of mounts) {
      const path = join(plan.project.dir, source);
      if ((await pathKind(path)) === undefined) {
        throw new LamError("LAM_E_FILE_UNREADABLE", `${key}: ${source} does not exist`, {
          hint: "create it, or change the parameter that names it",
        });
      }
      const inside = relative(root, await canonicalPath(path));
      if (inside.startsWith("..") || isAbsolute(inside)) {
        throw new LamError("LAM_E_PATH_ESCAPE", `${key}: ${source} is a link out of the project`);
      }
    }
  }
}

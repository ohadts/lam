import { rename } from "node:fs/promises";
import { join } from "node:path";
import { parseMachineFile } from "../load.js";
import type { ProjectsRegistry } from "../schema/machine-files.js";
import { retryTransient, writeFileAtomic } from "../util/atomic.js";
import { readTextIfExists } from "../util/files.js";
import { type ProjectLockOptions, withSharedFileLock } from "./project-lock.js";

/**
 * Change `projects.json`. All projects share the file, so it has its own short lock, for which
 * other processes wait. A damaged file is moved aside and rebuilt (specs/03 §4).
 */
export async function updateProjectsRegistry(
  home: string,
  change: (registry: ProjectsRegistry) => void,
  options: ProjectLockOptions = {},
): Promise<{ notice?: string }> {
  const path = join(home, "projects.json");
  return withSharedFileLock(
    `${path}.lock`,
    async () => {
      const text = await readTextIfExists(path);
      const parsed = text === undefined ? undefined : parseMachineFile("projects", text, path);
      let notice: string | undefined;
      if (parsed && !parsed.model) {
        const backup = `${path}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
        await retryTransient(() => rename(path, backup));
        notice = `projects.json was damaged; it was moved to ${backup}`;
      }
      const registry = parsed?.model ?? { projectsVersion: 1 as const, projects: {} };
      change(registry);
      await writeFileAtomic(path, `${JSON.stringify(registry, null, 2)}\n`, { mode: 0o600 });
      return notice === undefined ? {} : { notice };
    },
    options,
  );
}

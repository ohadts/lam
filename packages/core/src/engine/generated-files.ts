import { chmod, mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { STATE_DIR, ensureStateDir } from "../state/state-store.js";
import type { Plan, PlannedFile } from "../plan/plan.js";
import { errorCode, writeFileAtomic } from "../util/atomic.js";
import { plannedServices } from "./reconcile.js";

export function fileBytes({ encoding, content }: PlannedFile): Buffer {
  return Buffer.from(String(content.value), encoding);
}

async function isCurrent(path: string, wanted: Buffer): Promise<boolean> {
  try {
    return wanted.equals(await readFile(path));
  } catch {
    return false;
  }
}

/** Paths below a folder, with forward slashes. */
async function listFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => !entry.isDirectory())
      .map((entry) =>
        join(entry.parentPath, entry.name)
          .slice(dir.length + 1)
          .replaceAll("\\", "/"),
      );
  } catch (error) {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  }
}

/** Services whose files on disk differ from the plan. Changes nothing. */
export async function findDamagedFiles(plan: Plan): Promise<Set<string>> {
  const root = join(plan.project.dir, STATE_DIR);
  const damaged = new Set<string>();
  await Promise.all(
    plannedServices(plan).map(async ({ key, files }) => {
      for (const mount of files) {
        const same = await Promise.all(
          mount.entries.map((entry) => isCurrent(join(root, entry.path), fileBytes(entry))),
        );
        const extra =
          mount.directory && (await listFiles(join(root, mount.path))).length !== same.length;
        if (extra || same.includes(false)) damaged.add(key);
      }
    }),
  );
  return damaged;
}

/**
 * Write the files of some services. They stay readable for every user, because containers often
 * run as another one; the folder `.lam` itself is private (specs/06 §6).
 */
export async function writeGeneratedFiles(plan: Plan, keys: ReadonlySet<string>): Promise<void> {
  const root = join(plan.project.dir, STATE_DIR);
  await ensureStateDir(root);
  for (const { key, files } of plannedServices(plan)) {
    if (!keys.has(key)) continue;
    await rm(join(root, "generated", key), { recursive: true, force: true });
    for (const mount of files) {
      if (mount.directory) await mkdir(join(root, mount.path), { recursive: true });
      for (const entry of mount.entries) {
        const path = join(root, entry.path);
        await writeFileAtomic(path, fileBytes(entry));
        await chmod(path, 0o644);
        // The umask may have removed the permissions folders need.
        for (let dir = dirname(path); dir.length > root.length; dir = dirname(dir)) {
          await chmod(dir, 0o755);
        }
      }
      if (mount.directory) await chmod(join(root, mount.path), 0o755);
    }
  }
}

export async function removeGeneratedFiles(
  projectDir: string,
  keys: readonly string[],
): Promise<void> {
  for (const key of keys) {
    await rm(join(projectDir, STATE_DIR, "generated", key), { recursive: true, force: true });
  }
}

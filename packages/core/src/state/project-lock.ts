import { rmSync } from "node:fs";
import { open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { LamError } from "../errors/lam-error.js";
import { errorCode, retryTransient } from "../util/atomic.js";
import { STATE_DIR, ensureStateDir } from "./state-store.js";

/** How long a lock file without readable content may still be one that is being written. */
const WRITE_GRACE_MS = 5_000;

export interface ProjectLockOptions {
  pid?: number;
  /** Whether a process exists. Replaced in tests. */
  isRunning?: (pid: number) => boolean;
}

export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return errorCode(error) === "EPERM";
  }
}

const held = new Set<string>();

/** Release the locks of this process. Synchronous, for use when the process exits. */
export function releaseHeldLocks(): void {
  for (const path of held) rmSync(path, { force: true });
  held.clear();
}

/**
 * Run `action` while holding `.lam/lock.pid`, so that only one lam process changes a project at a
 * time (specs/01 §8). A lock left behind by a process that no longer exists is replaced.
 */
export async function withProjectLock<Result>(
  projectDir: string,
  action: () => Promise<Result>,
  { pid = process.pid, isRunning = isProcessRunning }: ProjectLockOptions = {},
): Promise<Result> {
  const dir = join(projectDir, STATE_DIR);
  const path = join(dir, "lock.pid");
  await ensureStateDir(dir);
  if (!(await create(path, pid))) await takeOver(path, pid, isRunning);
  held.add(path);
  try {
    return await action();
  } finally {
    await retryTransient(() => rm(path, { force: true }));
    held.delete(path);
  }
}

/** Create the file, or return false when it exists. */
async function create(path: string, pid: number): Promise<boolean> {
  try {
    const file = await open(path, "wx", 0o600);
    try {
      await file.writeFile(`${pid}\n`);
    } finally {
      await file.close();
    }
    return true;
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
}

/** The process that owns a lock file, `"unknown"` while it is being written, or undefined. */
async function ownerOf(path: string): Promise<number | "unknown" | undefined> {
  try {
    const pid = Number((await readFile(path, "utf8")).trim());
    if (Number.isInteger(pid) && pid > 0) return pid;
    const { mtimeMs } = await stat(path);
    return Date.now() - mtimeMs < WRITE_GRACE_MS ? "unknown" : undefined;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

async function takeOver(
  path: string,
  pid: number,
  isRunning: (pid: number) => boolean,
): Promise<void> {
  const isLive = async (file: string): Promise<number | "unknown" | undefined> => {
    const owner = await ownerOf(file);
    return owner === "unknown" || (owner !== undefined && isRunning(owner)) ? owner : undefined;
  };
  const refuse = (owner: number | "unknown"): never => {
    throw new LamError(
      "LAM_E_LOCKED",
      `another lam process${owner === "unknown" ? "" : ` (pid ${owner})`} is changing this project`,
    );
  };
  const owner = await isLive(path);
  if (owner !== undefined) refuse(owner);

  // Two processes may find the same stale lock. Only the one holding this guard may remove it,
  // otherwise the second could delete the fresh lock of the first.
  const guard = `${path}.recover`;
  if (!(await create(guard, pid))) {
    const recovering = await isLive(guard);
    if (recovering !== undefined) refuse(recovering);
    await rm(guard, { force: true });
    if (!(await create(guard, pid))) refuse("unknown");
  }
  try {
    const current = await isLive(path);
    if (current !== undefined) refuse(current);
    await rm(path, { force: true });
    if (!(await create(path, pid))) refuse("unknown");
  } finally {
    await rm(guard, { force: true });
  }
}

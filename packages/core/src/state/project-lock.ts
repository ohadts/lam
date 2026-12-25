import { rmSync } from "node:fs";
import { mkdir, open, readFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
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
  options: ProjectLockOptions = {},
): Promise<Result> {
  const dir = join(projectDir, STATE_DIR);
  await ensureStateDir(dir);
  return withFileLock(join(dir, "lock.pid"), action, options);
}

export type ProjectLockState =
  | { status: "free" }
  /** `stale`: its process is gone, and the next command replaces it. */
  | { status: "held" | "stale"; pid?: number };

/** Who holds the lock of a project. Changes nothing. */
export async function inspectProjectLock(
  projectDir: string,
  isRunning: (pid: number) => boolean = isProcessRunning,
): Promise<ProjectLockState> {
  const owner = await ownerOf(join(projectDir, STATE_DIR, "lock.pid"));
  if (owner === "gone") return { status: "free" };
  if (owner === "unknown") return { status: "held" };
  if (owner === "invalid") return { status: "stale" };
  return { status: isRunning(owner) ? "held" : "stale", pid: owner };
}

/** Run `action` while holding a lock file. Fails at once when another live process holds it. */
export async function withFileLock<Result>(
  path: string,
  action: () => Promise<Result>,
  { pid = process.pid, isRunning = isProcessRunning }: ProjectLockOptions = {},
): Promise<Result> {
  await mkdir(dirname(path), { recursive: true });
  if (!(await create(path, pid))) await takeOver(path, pid, isRunning);
  held.add(path);
  try {
    return await action();
  } finally {
    await retryTransient(() => rm(path, { force: true }));
    held.delete(path);
  }
}

const WAIT_MS = 10_000;

/** Like `withFileLock`, but wait for other processes. For short changes to shared files. */
export async function withSharedFileLock<Result>(
  path: string,
  action: () => Promise<Result>,
  options: ProjectLockOptions = {},
): Promise<Result> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    let acquired = false;
    try {
      return await withFileLock(
        path,
        () => {
          acquired = true;
          return action();
        },
        options,
      );
    } catch (error) {
      const busy = !acquired && error instanceof LamError && error.code === "LAM_E_LOCKED";
      if (!busy || Date.now() > deadline) throw error;
      await sleep(20 + Math.random() * 40);
    }
  }
}

/** Create the file, or return false when it exists. */
async function create(path: string, pid: number): Promise<boolean> {
  try {
    // Windows refuses for a moment while the file of the previous owner is being deleted.
    const file = await retryTransient(() => open(path, "wx", 0o600));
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

/** The process that owns a lock file, or `"unknown"` while it is being written. */
async function ownerOf(path: string): Promise<number | "unknown" | "invalid" | "gone"> {
  try {
    const pid = Number((await retryTransient(() => readFile(path, "utf8"))).trim());
    if (Number.isInteger(pid) && pid > 0) return pid;
    const { mtimeMs } = await stat(path);
    return Date.now() - mtimeMs < WRITE_GRACE_MS ? "unknown" : "invalid";
  } catch (error) {
    if (errorCode(error) === "ENOENT") return "gone";
    throw error;
  }
}

async function takeOver(
  path: string,
  pid: number,
  isRunning: (pid: number) => boolean,
): Promise<void> {
  const refuse = (owner: number | "unknown"): never => {
    throw new LamError(
      "LAM_E_LOCKED",
      `another lam process${owner === "unknown" ? "" : ` (pid ${owner})`} is changing the same files`,
    );
  };
  /** Refuse a lock in use. Returns whether there is a stale file to remove. */
  const isStale = async (file: string): Promise<boolean> => {
    const owner = await ownerOf(file);
    if (owner === "gone") return false;
    if (owner === "unknown" || (owner !== "invalid" && isRunning(owner))) refuse(owner);
    return true;
  };
  // A file that is gone was released, and another process may create a new one at any moment.
  // Only a stale file may be removed: nobody can replace it while it exists.
  const replace = async (file: string): Promise<void> => {
    if (await isStale(file)) await retryTransient(() => rm(file, { force: true }));
    if (!(await create(file, pid))) refuse("unknown");
  };
  if (!(await isStale(path))) {
    if (!(await create(path, pid))) refuse("unknown");
    return;
  }

  // Two processes may find the same stale lock. Only the one holding this guard may remove it,
  // otherwise the second could delete the fresh lock of the first.
  const guard = `${path}.recover`;
  if (!(await create(guard, pid))) await replace(guard);
  try {
    await replace(path);
  } finally {
    await retryTransient(() => rm(guard, { force: true }));
  }
}

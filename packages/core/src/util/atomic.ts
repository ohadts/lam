import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** Codes Windows reports while an antivirus or indexer briefly holds a file (specs/06 §2). */
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_DELAYS_MS = [10, 25, 50, 100, 200, 400];

/** Run a file operation again when another process briefly blocks it. */
export async function retryTransient<Result>(
  operation: () => Promise<Result>,
  delays: readonly number[] = RETRY_DELAYS_MS,
): Promise<Result> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !TRANSIENT.has(errorCode(error) ?? "")) throw error;
      await sleep(delay);
    }
  }
}

export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

const unfinished = new Set<string>();

/** Path for a temporary file or folder next to `path`, removed by `removeUnfinished`. */
export function temporaryPath(path: string): string {
  const temporary = `${path}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`;
  unfinished.add(temporary);
  return temporary;
}

export function finishTemporary(path: string): void {
  unfinished.delete(path);
}

/** Delete what interrupted writes left behind. Synchronous, for use when the process exits. */
export function removeUnfinished(): void {
  for (const path of unfinished) rmSync(path, { recursive: true, force: true });
  unfinished.clear();
}

const TEMPORARY = /\.(\d+)-[0-9a-f]{8}\.tmp$/;

/** Whether a process exists. */
export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return errorCode(error) === "EPERM";
  }
}

/**
 * Delete temporary files and folders in `dir` whose process is gone, for example because the
 * computer was switched off. They can hold copies of data and secrets. What cannot be read or deleted
 * stays: no command should fail because of it.
 */
export async function removeAbandoned(
  dir: string,
  { recursive = false, isRunning = isProcessRunning } = {},
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    const pid = TEMPORARY.exec(entry.name)?.[1];
    if (pid !== undefined) {
      if (isRunning(Number(pid))) continue;
      await rm(path, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    } else if (recursive && entry.isDirectory()) {
      await removeAbandoned(path, { recursive, isRunning });
    }
  }
}

export interface AtomicWriteOptions {
  mode?: number;
  /** Replaced in tests. */
  rename?: typeof rename;
}

/** Write a file so that readers see either the old or the new content, never a part of it. */
export async function writeFileAtomic(
  path: string,
  content: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const move = options.rename ?? rename;
  await mkdir(dirname(path), { recursive: true });
  const temporary = temporaryPath(path);
  try {
    await writeFile(temporary, content, { flag: "wx", mode: options.mode ?? 0o644, flush: true });
    await retryTransient(() => move(temporary, path));
  } finally {
    await rm(temporary, { force: true });
    finishTemporary(temporary);
  }
}

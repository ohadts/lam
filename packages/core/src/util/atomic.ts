import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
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

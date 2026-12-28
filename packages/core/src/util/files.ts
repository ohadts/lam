import { readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { LamError } from "../errors/lam-error.js";
import { errorCode, retryTransient } from "./atomic.js";

/** Content of a text file, or undefined when there is no such file. */
export async function readTextIfExists(path: string): Promise<string | undefined> {
  try {
    return await retryTransient(() => readFile(path, "utf8"));
  } catch (error) {
    if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return undefined;
    throw new LamError("LAM_E_FILE_UNREADABLE", `cannot read ${path}`, { cause: error });
  }
}

export async function pathKind(path: string): Promise<"file" | "directory" | undefined> {
  try {
    const info = await retryTransient(() => stat(path));
    return info.isDirectory() ? "directory" : info.isFile() ? "file" : undefined;
  } catch {
    return undefined;
  }
}

/** Absolute path with links resolved and, on Windows and macOS, the case used on disk. */
export async function canonicalPath(path: string): Promise<string> {
  try {
    return await retryTransient(() => realpath(path));
  } catch {
    return resolve(path);
  }
}

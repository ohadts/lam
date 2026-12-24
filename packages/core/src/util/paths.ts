import { posix } from "node:path";

/** Why a relative path is not acceptable, or undefined when it stays inside its root. */
export function relativePathProblem(path: string): string | undefined {
  if (path === "") return "is empty";
  if (path.includes("\0")) return "contains a null character";
  if (path.includes("\\")) return "must use forward slashes";
  if (/^[a-z]:/i.test(path)) return "must be relative, without a drive letter";
  if (path.startsWith("/") || path.startsWith("~")) return "must be relative";
  const normalized = posix.normalize(path);
  if (normalized === ".." || normalized.startsWith("../")) return "leaves its root folder";
  return undefined;
}

/** Why a container path is not acceptable, or undefined when it is a clean absolute path. */
export function containerPathProblem(path: string): string | undefined {
  if (path.includes("\0")) return "contains a null character";
  if (path.includes("\\")) return "must use forward slashes";
  if (!path.startsWith("/")) return "must be an absolute container path";
  if (path.split("/").includes("..")) return "must not contain `..`";
  if (posix.normalize(path) === "/") return "must not be the container root";
  return undefined;
}

function trimmed(path: string): string {
  return posix.normalize(path).replace(/\/$/, "");
}

export function samePath(a: string, b: string): boolean {
  return trimmed(a) === trimmed(b);
}

/** True when the paths are equal or one contains the other. */
export function pathsOverlap(a: string, b: string): boolean {
  const [x, y] = [trimmed(a), trimmed(b)];
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

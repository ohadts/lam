import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Names of the built-in assets. Each has a folder in `assets/` with its manifest. */
export const BUILTIN_ASSETS: readonly string[] = ["postgres", "redis"];

/**
 * Folder with the built-in assets. The CLI bundle carries a copy next to its own file; everywhere
 * else they are in this package.
 */
export function catalogDir(): string {
  const bundled = fileURLToPath(new URL("./assets/", import.meta.url));
  return existsSync(bundled) ? bundled : fileURLToPath(new URL("../assets/", import.meta.url));
}

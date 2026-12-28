import { readFileSync } from "node:fs";

/** Version from this package's package.json, one level above both `src/` and `dist/`. */
export function readCliVersion(): string {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  return manifest.version;
}

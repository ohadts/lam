/**
 * Compares the index of built-in assets with the one of an earlier release. Projects are locked to
 * what that release shipped, so nothing in it may change or disappear (specs/04 §5).
 *
 *   tsx --conditions lam-source scripts/release/index-check.ts <earlier package> <new package>
 */
import { argv } from "node:process";
import { fileURLToPath } from "node:url";
import {
  type ReleaseIndex,
  ReleaseIndexSchema,
  canonicalJson,
} from "../../packages/core/src/index.js";
import { packageFiles } from "./package.js";

export function indexProblems(earlier: ReleaseIndex, current: ReleaseIndex): string[] {
  const problems: string[] = [];
  for (const [name, versions] of Object.entries(earlier.assets)) {
    for (const [version, entry] of Object.entries(versions)) {
      const now = current.assets[name]?.[version];
      if (!now) problems.push(`${name} ${version} is no longer in the index`);
      else if (canonicalJson(now) !== canonicalJson(entry)) {
        problems.push(`${name} ${version} was released and has changed since`);
      }
    }
  }
  return problems;
}

export async function indexOf(path: string): Promise<ReleaseIndex> {
  const file = (await packageFiles(path)).get("dist/release-index.json");
  if (!file) throw new Error(`${path} has no index of built-in assets`);
  return ReleaseIndexSchema.parse(JSON.parse(file.toString("utf8")));
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const [, , earlier, current] = argv;
  if (!earlier || !current) throw new Error("name the earlier and the new package");
  const problems = indexProblems(await indexOf(earlier), await indexOf(current));
  for (const problem of problems) console.error(`- ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  else console.log("Everything the earlier release shipped is still there.");
}

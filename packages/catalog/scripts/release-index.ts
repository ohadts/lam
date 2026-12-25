/** Brings release-index.json up to date with the assets. Runs as part of `pnpm generate`. */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ReleaseIndexSchema } from "@lam/core";
import { BUILTIN_ASSETS } from "../src/index.js";
import { currentIndex } from "./releases.js";

const path = fileURLToPath(new URL("../release-index.json", import.meta.url));
const known = ReleaseIndexSchema.parse(JSON.parse(await readFile(path, "utf8")));
await writeFile(path, `${JSON.stringify(await currentIndex(known, BUILTIN_ASSETS), null, 2)}\n`);

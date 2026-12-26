/** Writes the generated pages of the documentation. Run with `pnpm generate`. */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { renderDocs } from "./render-docs.js";

const docs = fileURLToPath(new URL("../../../docs/", import.meta.url));
const pages = renderDocs();
for (const folder of ["assets", "reference"]) {
  // Everything in these folders is generated, so what is no longer made goes away.
  for (const file of readdirSync(docs + folder)) {
    if (!(`${folder}/${file}` in pages)) rmSync(`${docs}${folder}/${file}`);
  }
}
for (const [path, content] of Object.entries(pages)) {
  mkdirSync(dirname(docs + path), { recursive: true });
  writeFileSync(docs + path, content);
}

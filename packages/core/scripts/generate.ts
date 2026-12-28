/** Regenerates the committed JSON Schemas and docs/errors.md. Run with `pnpm generate`. */
import { mkdirSync, writeFileSync } from "node:fs";
import { renderErrorDocs, renderJsonSchemas } from "../src/index.js";

const schemaDir = new URL("../schema/", import.meta.url);
mkdirSync(schemaDir, { recursive: true });
for (const [name, content] of Object.entries(renderJsonSchemas())) {
  writeFileSync(new URL(name, schemaDir), content);
}
writeFileSync(new URL("../../../docs/errors.md", import.meta.url), renderErrorDocs());

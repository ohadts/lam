import { z } from "zod";
import { FILE_KINDS, type FileKind } from "../migrate/migrate.js";
import { FILE_SCHEMAS } from "./files.js";

/**
 * Content of every packages/core/schema/*.v1.json file, by file name. They describe what users
 * write, so fields with defaults are optional. Checks JSON Schema cannot express are left out.
 */
export function renderJsonSchemas(): Record<string, string> {
  const kinds = Object.keys(FILE_SCHEMAS) as FileKind[];
  return Object.fromEntries(
    kinds.map((kind) => {
      // Draft 7 is what the YAML language server supports best.
      const schema = z.toJSONSchema(FILE_SCHEMAS[kind], { target: "draft-7", io: "input" });
      const content = { title: `LAM ${FILE_KINDS[kind].label}`, ...schema };
      return [`${kind}.v1.json`, `${JSON.stringify(content, null, 2)}\n`];
    }),
  );
}

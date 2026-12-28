import { z } from "zod";
import { isRecord } from "../util/data.js";
import { FILE_KINDS, type FileKind } from "../migrate/migrate.js";
import { describeField } from "./descriptions.js";
import { FILE_SCHEMAS } from "./files.js";

type Node = Record<string, unknown>;
const asNode = (value: unknown): Node | undefined => (isRecord(value) ? value : undefined);

/** Add descriptions to all fields that have none. */
function describe(node: Node, file: string, path: string): void {
  const visit = (child: unknown, childPath: string): void => {
    const field = asNode(child);
    if (!field) return;
    const text = describeField(file, childPath);
    if (text !== undefined && childPath !== path) field.description ??= text;
    describe(field, file, childPath);
  };
  const prefix = path === "" ? "" : `${path}.`;
  for (const [name, child] of Object.entries(asNode(node.properties) ?? {})) {
    visit(child, prefix + name);
  }
  // Entries of a map have names of their own, which says enough.
  const entry = asNode(node.additionalProperties);
  if (entry) describe(entry, file, `${prefix}<name>`);
  const items = asNode(node.items);
  if (items) describe(items, file, `${path}[]`);
  for (const part of [node.allOf, node.anyOf].flat())
    if (isRecord(part)) describe(part, file, path);
  for (const [name, child] of Object.entries(asNode(node.definitions) ?? {})) {
    if (isRecord(child)) describe(child, name, "");
  }
}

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
      const { label } = FILE_KINDS[kind];
      // The other files are written by lamctl only.
      if (kind === "project" || kind === "asset") describe(schema, label, "");
      const content = { title: `lamctl ${label}`, ...schema };
      return [`${kind}.v1.json`, `${JSON.stringify(content, null, 2)}\n`];
    }),
  );
}

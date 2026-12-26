/** Pages of the documentation that are made from the program, the schemas and the catalog. */
import { readFileSync, readdirSync } from "node:fs";
import { catalogDir } from "@lam/catalog";
import { renderJsonSchemas } from "@lam/core";
import type { Command } from "commander";
import { createProgram } from "../src/program.js";

const note = (source: string): string =>
  `<!-- Generated from ${source} by \`pnpm generate\`. Do not edit. -->`;
/** Text for a cell of a table. */
const cell = (text: string): string =>
  text
    .replaceAll("|", "\\|")
    .replaceAll("<", "&lt;")
    .replaceAll("{{", "&#123;&#123;")
    .replaceAll("\n", " ");
const code = (text: string): string => `\`${text.replaceAll("|", "\\|")}\``;

export { ERROR_CODES, NPM_PACKAGE } from "@lam/core";
export type { Command } from "commander";

export interface DocumentedCommand {
  /** Such as `asset new`. */
  name: string;
  command: Command;
}

/** All commands that can be run, without the hidden ones. */
export function documentedCommands(): DocumentedCommand[] {
  const visit = (parent: Command, path: string[]): DocumentedCommand[] =>
    parent
      .createHelp()
      .visibleCommands(parent)
      .filter((command) => command.name() !== "help")
      .flatMap((command) => {
        const names = [...path, command.name()];
        return command.commands.length > 0
          ? visit(command, names)
          : [{ name: names.join(" "), command }];
      });
  return visit(
    createProgram(() => Promise.resolve()),
    [],
  );
}

function renderCommands(): string {
  const program = createProgram(() => Promise.resolve());
  const flags = (command: Command): string[] => {
    const options = command.options.filter(({ hidden }) => !hidden);
    if (options.length === 0) return [];
    const rows = options.map(({ flags: usage, description, argChoices }) => {
      const choices = argChoices ? ` (${argChoices.join(", ")})` : "";
      return `| ${code(usage)} | ${cell(description + choices)} |`;
    });
    return ["", "| Flag | Meaning |", "| --- | --- |", ...rows];
  };
  const sections = documentedCommands().map(({ name, command }) => {
    const parents = name.split(" ").slice(0, -1);
    const aliases = command.aliases().map((alias) => code(["lamctl", ...parents, alias].join(" ")));
    const args = command.registeredArguments.filter(({ description }) => description);
    return [
      `## \`lamctl ${name}\``,
      "",
      `${sentence(command.description())}`,
      "",
      "```text",
      `lamctl ${[...parents, command.name(), command.usage()].join(" ")}`,
      "```",
      ...(aliases.length > 0 ? ["", `Also: ${aliases.join(", ")}`] : []),
      ...(args.length > 0
        ? [
            "",
            "| Argument | Meaning |",
            "| --- | --- |",
            ...args.map((item) => `| ${code(item.name())} | ${cell(item.description)} |`),
          ]
        : []),
      ...flags(command),
    ].join("\n");
  });
  return `# All commands

${note("the program")}

What \`lamctl help <command>\` shows. [Command line](../cli.md) explains the commands in more detail.

## Global flags
${flags(program).join("\n")}

${sections.join("\n\n")}
`;
}

const sentence = (text: string): string =>
  text === "" ? "" : `${text[0]!.toUpperCase()}${text.slice(1)}${/[.?!]$/.test(text) ? "" : "."}`;

interface Schema {
  type?: string | string[];
  description?: string;
  default?: unknown;
  const?: unknown;
  enum?: unknown[];
  pattern?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: Schema | boolean;
  propertyNames?: Schema;
  items?: Schema;
  anyOf?: Schema[];
  allOf?: Schema[];
  $ref?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  definitions?: Record<string, Schema>;
}

/** Rows for a schema and everything in it, until a definition of its own begins. */
function schemaRows(schema: Schema, path: string, isRequired: boolean, isRoot = false): string[] {
  const rows: string[] = [];
  if (!isRoot) {
    const isEmpty = /^(\{\}|\[\])$/.test(JSON.stringify(schema.default ?? null));
    const fallback =
      schema.default === undefined || isEmpty ? "" : code(JSON.stringify(schema.default));
    rows.push(
      `| ${code(path)} | ${typeOf(schema)} | ${isRequired ? "yes" : fallback} | ${cell(schema.description ?? "")} |`,
    );
  }
  for (const part of [schema, ...(schema.allOf ?? []), ...(schema.anyOf ?? [])]) {
    const prefix = path === "" ? "" : `${path}.`;
    for (const [name, child] of Object.entries(part.properties ?? {})) {
      rows.push(...schemaRows(child, prefix + name, part.required?.includes(name) ?? false));
    }
    const entry = part.additionalProperties;
    if (typeof entry === "object") {
      rows.push(...schemaRows(entry, `${prefix}<name>`, false, true));
    }
    const { items } = part;
    if (items && (items.properties ?? items.anyOf ?? items.allOf)) {
      rows.push(...schemaRows(items, `${path}[]`, false, true));
    }
  }
  return [...new Set(rows)];
}

function typeOf(schema: Schema): string {
  if (schema.$ref) {
    const name = schema.$ref.split("/").at(-1)!;
    return name === "#" ? "object" : `[${name}](#${name.toLowerCase()})`;
  }
  if (schema.const !== undefined) return code(JSON.stringify(schema.const));
  if (schema.enum) return schema.enum.map((value) => code(String(value))).join(", ");
  if (schema.anyOf) return [...new Set(schema.anyOf.map(typeOf))].join(" or ");
  if (schema.type === "array") return `list of ${schema.items ? typeOf(schema.items) : "values"}`;
  if (schema.type === "object") {
    const entry = schema.additionalProperties;
    if (schema.properties || typeof entry !== "object" || !(entry.type ?? entry.$ref)) return "map";
    return entry.properties ? "map" : `map of ${typeOf(entry)}`;
  }
  const { minimum, maximum } = schema;
  const isLimited = maximum !== undefined && maximum < Number.MAX_SAFE_INTEGER;
  const range = isLimited ? ` (${minimum ?? 0} to ${maximum})` : "";
  return `${[schema.type ?? "any value"].flat().join(" or ")}${range}`;
}

const HEADER = "| Field | Value | Default or required | Meaning |\n| --- | --- | --- | --- |";

function renderSchema(file: string, title: string, intro: string, split: string): string {
  const schema = JSON.parse(renderJsonSchemas()[file]!) as Schema;
  // A table for each part of the file, because one for everything would be too long to read.
  const sections: string[] = [];
  const add = (name: string, part: Schema, isRequired: boolean): void => {
    if (name === split) {
      for (const [key, child] of Object.entries(part.properties ?? {})) {
        add(`${name}.${key}`, child, part.required?.includes(key) ?? false);
      }
      return;
    }
    const rows = schemaRows(part, name, isRequired);
    sections.push(`## \`${name}\`\n\n${HEADER}\n${rows.join("\n")}`);
  };
  for (const [name, part] of Object.entries(schema.properties ?? {})) {
    add(name, part, schema.required?.includes(name) ?? false);
  }
  for (const [name, part] of Object.entries(schema.definitions ?? {})) {
    sections.push(`## ${name}\n\n${HEADER}\n${schemaRows(part, "", false, true).join("\n")}`);
  }
  return `# ${title}\n\n${note(`the schema ${file}`)}\n\n${intro}\n\n${sections.join("\n\n")}\n`;
}

/** Names of the built-in assets. */
export const catalogAssets = (): string[] => readdirSync(catalogDir()).sort();

function renderAsset(name: string): string {
  const readme = readFileSync(`${catalogDir()}/${name}/README.md`, "utf8").replaceAll("\r\n", "\n");
  const [title = "", ...rest] = readme.split("\n");
  return [title, "", note(`packages/catalog/assets/${name}/README.md`), ...rest]
    .join("\n")
    .replaceAll(/\]\(\.\.\/([\w-]+)\/README\.md/g, "](./$1.md")
    .replaceAll(/\]\((?:\.\.\/){4}docs\//g, "](../");
}

/** Every generated page by its path in `docs/`. */
export function renderDocs(): Record<string, string> {
  const assets = catalogAssets();
  const pages = Object.fromEntries(assets.map((name) => [`assets/${name}.md`, renderAsset(name)]));
  const rows = assets.map((name) => {
    const [first = ""] = pages[`assets/${name}.md`]!.split("\n");
    return `| [${name}](./${name}.md) | ${first.replace(/^# /, "")} |`;
  });
  return {
    ...pages,
    "assets/index.md": `# Built-in assets\n\n${note("the catalog")}\n\nInstall one with \`lamctl install <name>\`. \`lamctl info <name>\` shows the same facts in the terminal.\n\n| Name | What it is |\n| --- | --- |\n${rows.join("\n")}\n`,
    "reference/commands.md": renderCommands(),
    "reference/lam-yaml.md": renderSchema(
      "project.v1.json",
      "lam.yaml",
      "Every field of `lam.yaml`. [File formats](../files.md) explains how they work together.",
      "",
    ),
    "reference/asset-manifest.md": renderSchema(
      "asset.v1.json",
      "Asset manifest",
      "Every field of `*.lam.yaml`. Start with [Writing assets](../custom-assets.md).",
      "spec",
    ),
  };
}

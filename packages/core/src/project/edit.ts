import { isDeepStrictEqual } from "node:util";
import {
  type Document,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
  Document as YamlDocument,
  isAlias,
  isCollection,
  isMap,
  isScalar,
  isSeq,
  visit,
} from "yaml";
import { LamError } from "../errors/lam-error.js";
import type { InstanceSpecInput } from "../schema/project-file.js";
import { type DataPath, clonePlain, formatPath, getIn, isRecord, setOwn } from "../util/data.js";
import { YamlFile, keyText } from "../yaml/yaml-file.js";

export type EditOperation =
  | { op: "add-instance"; name: string; spec: InstanceSpecInput }
  /** Also drops the instance from profiles, `env.include` and `env.prefix`. */
  | { op: "remove-instance"; name: string }
  | { op: "set-param"; instance: string; param: string; value: unknown }
  | { op: "set-port"; instance: string; port: string; hostPort: number }
  | { op: "set-registry"; name: string; locator: string }
  | { op: "remove-registry"; name: string };

/**
 * Apply edits to lam.yaml and return the new file. Only the affected lines change: every other
 * byte, including comments, alignment and line endings, stays as it was.
 *
 * The result is not validated against the project schema.
 */
export function editProjectFile(doc: YamlFile, operations: readonly EditOperation[]): YamlFile {
  return operations.reduce(applyOperation, doc);
}

function applyOperation(file: YamlFile, operation: EditOperation): YamlFile {
  const data = file.toData();
  const requireInstance = (name: string): void => {
    if (getIn(data, ["assets", name]) !== undefined) return;
    throw new LamError("LAM_E_REFERENCE_UNKNOWN", `there is no instance named \`${name}\``);
  };
  switch (operation.op) {
    case "add-instance": {
      const { name, spec } = operation;
      if (getIn(data, ["assets", name]) !== undefined) {
        throw new LamError("LAM_E_INSTANCE_EXISTS", `instance \`${name}\` already exists`);
      }
      return setValue(file, ["assets", name], spec);
    }
    case "remove-instance": {
      const { name } = operation;
      requireInstance(name);
      let result = removeValue(file, ["assets", name]);
      if (getIn(data, ["env", "prefix", name]) !== undefined) {
        result = removeValue(result, ["env", "prefix", name]);
      }
      const profiles = getIn(data, ["profiles"]);
      const lists: DataPath[] = [
        ["env", "include"],
        ...Object.keys(isRecord(profiles) ? profiles : {}).map((key) => ["profiles", key]),
      ];
      for (const path of lists) {
        const members = getIn(data, path);
        if (!Array.isArray(members)) continue;
        // From the end, so that removing one item does not move the others.
        for (let index = members.length - 1; index >= 0; index--) {
          if (members[index] === name) result = removeValue(result, [...path, index]);
        }
      }
      return result;
    }
    case "set-param":
      requireInstance(operation.instance);
      return setValue(
        file,
        ["assets", operation.instance, "with", operation.param],
        operation.value,
      );
    case "set-port":
      requireInstance(operation.instance);
      return setValue(
        file,
        ["assets", operation.instance, "ports", operation.port],
        operation.hostPort,
      );
    case "set-registry":
      return setValue(file, ["registries", operation.name], operation.locator);
    case "remove-registry": {
      const others = Object.keys(getIn(data, ["registries"]) ?? {}).length > 1;
      return removeValue(file, others ? ["registries", operation.name] : ["registries"]);
    }
  }
}

/** Set a value, creating the mappings that lead to it. */
export function setValue(file: YamlFile, path: DataPath, value: unknown): YamlFile {
  const expected = clonePlain(file.toData() ?? {});
  let parent = expected as Record<string | number, unknown>;
  for (const segment of path.slice(0, -1)) {
    const child = parent[segment];
    if (child === null || child === undefined) setOwn(parent, String(segment), {});
    else if (typeof child !== "object") throw notEditable(file, path);
    parent = parent[segment] as Record<string | number, unknown>;
  }
  parent[path.at(-1)!] = clonePlain(value);
  return commit(
    file,
    path,
    expected,
    () => spliceValue(file, path, value),
    (document) => {
      if (document.contents === null) document.contents = document.createNode({}) as never;
      document.setIn(path, createNode(document, value));
    },
  );
}

/** Remove a mapping entry or list item. */
export function removeValue(file: YamlFile, path: DataPath): YamlFile {
  const expected = clonePlain(file.toData());
  const parent = getIn(expected, path.slice(0, -1));
  const last = path.at(-1)!;
  if (Array.isArray(parent)) parent.splice(last as number, 1);
  else if (isRecord(parent)) delete parent[last];
  return commit(
    file,
    path,
    expected,
    () => spliceRemoval(file, path),
    (document) => document.deleteIn(path),
  );
}

/**
 * Run the text edit and check that the result means exactly what was asked. Unusual layouts that
 * the text edit cannot handle go through the Document API, which keeps comments but may reflow
 * whitespace (ADR-008, ADR-113).
 */
function commit(
  file: YamlFile,
  path: DataPath,
  expected: unknown,
  splice: () => string | undefined,
  fallback: (document: Document.Parsed) => void,
): YamlFile {
  const accept = (text: string): YamlFile | undefined => {
    const result = new YamlFile(file.path, text);
    if (result.syntaxIssues().length > 0) return undefined;
    return isDeepStrictEqual(clonePlain(result.toData()), expected) ? result : undefined;
  };
  const spliced = splice();
  const direct = spliced === undefined ? undefined : accept(spliced);
  if (direct) return direct;

  const { document } = new YamlFile(file.path, file.text);
  if (document.errors.length > 0) throw notEditable(file, path);
  try {
    fallback(document);
  } catch {
    // The library refuses, for example, to write below an alias.
    throw notEditable(file, path);
  }
  const text = document.toString({ lineWidth: 0 });
  const result = accept(file.text.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text);
  if (!result) throw notEditable(file, path);
  return result;
}

function notEditable(file: YamlFile, path: DataPath): LamError {
  return new LamError("LAM_E_EDIT_FAILED", `cannot change ${formatPath(path)} in ${file.path}`);
}

// --- Text edits ---------------------------------------------------------------------------

function createNode(document: Document, value: unknown): Node {
  const node = document.createNode(value) as Node;
  // Short lists read better on one line: databases: [orders, orders_test]
  const flowLists = (seq: YAMLSeq): void => {
    if (seq.items.every((item) => isScalar(item))) seq.flow = true;
  };
  visit(node, { Seq: (_, seq) => flowLists(seq) });
  return node;
}

const STRINGIFY = { lineWidth: 0, flowCollectionPadding: false } as const;

/** One-line form, for use inside flow collections and after a key. */
function flowText(value: unknown): string {
  const document = new YamlDocument([value]);
  (document.contents as YAMLSeq).flow = true;
  const text = document.toString(STRINGIFY).trimEnd();
  if (!text.includes("\n")) return text.slice(1, -1);
  // JSON is valid YAML and never needs more than one line.
  return JSON.stringify(value);
}

/** Block form of `key: value`, indented. */
function blockText(key: string, value: unknown, indent: number, step: number): string {
  const document = new YamlDocument({});
  document.set(key, createNode(document, value));
  const text = document.toString({ ...STRINGIFY, indent: step });
  const pad = " ".repeat(indent);
  return text
    .trimEnd()
    .split("\n")
    .map((line) => (line === "" ? line : pad + line))
    .join("\n");
}

function range(node: Node): [start: number, end: number] {
  const [start, end] = node.range!;
  return [start, end];
}

/** End of a node's content, without the line breaks that belong to block collections. */
function contentEnd(text: string, node: Node): number {
  const [start, valueEnd] = range(node);
  let end = valueEnd;
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  return end;
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

/** Offset just after the line break that ends the line, or the end of the text. */
function nextLine(text: string, offset: number): number {
  const end = text.indexOf("\n", offset);
  return end < 0 ? text.length : end + 1;
}

/**
 * Start of the first line after `offset` that a block at `indent` does not own. Comments that
 * are indented at least as deep belong to the block.
 */
function blockEnd(text: string, offset: number, indent: number): number {
  let end = nextLine(text, offset);
  let cursor = end;
  while (cursor < text.length) {
    const next = nextLine(text, cursor);
    const line = text.slice(cursor, next);
    if (line.trim() !== "") {
      const comment = /^( *)#/.exec(line);
      if (!comment || comment[1]!.length < indent) break;
      end = next;
    }
    cursor = next;
  }
  return end;
}

/** Indentation used by the file, taken from its first nested mapping. */
function indentStep(file: YamlFile): number {
  const root = file.document.contents;
  if (isMap(root) && !root.flow) {
    const base = columnOf(file.text, root.items[0]);
    for (const pair of root.items) {
      if (!isMap(pair.value) || pair.value.flow || pair.value.items.length === 0) continue;
      const step = columnOf(file.text, pair.value.items[0]) - base;
      if (step > 0) return step;
    }
  }
  return 2;
}

function columnOf(text: string, pair: Pair | undefined): number {
  if (!pair) return 0;
  const [start] = range(pair.key as Node);
  return start - lineStart(text, start);
}

/** Insert whole lines at `offset`, which must be the start of a line or the end of the text. */
function insertLines(text: string, offset: number, lines: string): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const before = text.slice(0, offset);
  const separator = before === "" || before.endsWith("\n") ? "" : eol;
  const after = text.slice(offset);
  const ending = after === "" && separator !== "" ? "" : eol;
  return before + separator + lines.replaceAll("\n", eol) + ending + after;
}

/** The value to store at `path[depth]` so that `value` ends up at the full path. */
function nest(path: DataPath, depth: number, value: unknown): unknown {
  return path.slice(depth + 1).reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);
}

/** New text with the value set, or undefined when the layout is not supported. */
function spliceValue(file: YamlFile, path: DataPath, value: unknown): string | undefined {
  const { text } = file;
  const { node, pair, depth } = file.find(path);
  if (depth === path.length) {
    if (!pair) return undefined;
    return replaceValue(text, pair, node, value);
  }

  const key = String(path[depth]);
  const child = nest(path, depth, value);
  // Editing through an alias would change what the anchor belongs to.
  if (isAlias(pair?.value)) return undefined;
  if (isMap(node) && node.items.length > 0) {
    return node.flow
      ? insertInFlowMap(text, node, key, child)
      : insertInBlockMap(file, node, key, child);
  }

  // An empty entry: `assets:` or `assets: {}`. Start a block below it when it is in one.
  const empty = node === null || isMap(node) || (isScalar(node) && node.value === null);
  if (!pair || !empty) return undefined;
  const [keyStart] = range(pair.key as Node);
  const indent = keyStart - lineStart(text, keyStart);
  if (text.slice(lineStart(text, keyStart), keyStart).trim() !== "") {
    return replaceValue(text, pair, node, { [key]: child });
  }
  let edited = text;
  if (node && range(node)[1] > range(node)[0]) {
    const [start, end] = range(node);
    edited = text.slice(0, start).trimEnd() + text.slice(end);
  }
  const step = indentStep(file);
  const offset = blockEnd(edited, range(pair.key as Node)[1], indent + 1);
  return insertLines(edited, offset, blockText(key, child, indent + step, step));
}

function replaceValue(
  text: string,
  pair: Pair,
  node: Node | null,
  value: unknown,
): string | undefined {
  const rendered = flowText(value);
  const colon = text.indexOf(":", range(pair.key as Node)[1]);
  if (colon < 0) return undefined;
  if (!node || range(node)[0] === range(node)[1]) {
    return `${text.slice(0, colon + 1)} ${rendered}${text.slice(colon + 1)}`;
  }
  const [start] = range(node);
  const end = contentEnd(text, node);
  // Pull a block up to the line of its key, unless a comment sits in between.
  const gap = text.slice(colon + 1, start);
  const from = gap.trim() === "" && gap.includes("\n") ? colon + 1 : start;
  const space = from === start ? "" : " ";
  return text.slice(0, from) + space + rendered + text.slice(end);
}

function insertInFlowMap(text: string, map: YAMLMap, key: string, value: unknown): string {
  const last = map.items.at(-1)!;
  const end = contentEnd(text, (last.value ?? last.key) as Node);
  return `${text.slice(0, end)}, ${flowText(key)}: ${flowText(value)}${text.slice(end)}`;
}

function insertInBlockMap(file: YamlFile, map: YAMLMap, key: string, value: unknown): string {
  const { text } = file;
  const last = map.items.at(-1)!;
  const indent = columnOf(text, last);
  const step = indentStep(file);
  const end = contentEnd(text, (last.value ?? last.key) as Node);
  const offset = blockEnd(text, end, indent);
  // Follow the style of the file when it separates entries with blank lines.
  const previous = map.items.at(-2);
  let blank = "";
  if (previous) {
    const previousEnd = contentEnd(text, (previous.value ?? previous.key) as Node);
    const between = text.slice(previousEnd, range(last.key as Node)[0]);
    if (/\n[ \t]*\r?\n/.test(between)) blank = "\n";
  }
  return insertLines(text, offset, blank + blockText(key, value, indent, step));
}

/** New text without the entry, or undefined when the layout is not supported. */
function spliceRemoval(file: YamlFile, path: DataPath): string | undefined {
  const { text } = file;
  const { node: parent, pair: parentPair } = file.find(path.slice(0, -1));
  if (!isCollection(parent) || isAlias(parentPair?.value)) return undefined;
  const last = path.at(-1)!;
  const spans = isSeq(parent)
    ? parent.items.map((item) => [range(item as Node)[0], contentEnd(text, item as Node)] as const)
    : parent.items.map(
        (item) =>
          [range(item.key as Node)[0], contentEnd(text, (item.value ?? item.key) as Node)] as const,
      );
  const index = isSeq(parent)
    ? (last as number)
    : parent.items.findIndex((item) => keyText(item) === String(last));
  const span = spans[index];
  if (!span) return undefined;
  if (spans.length === 1) {
    return parentPair && replaceValue(text, parentPair, parent, isSeq(parent) ? [] : {});
  }
  if (parent.flow) {
    const [from, to] =
      index > 0 ? [spans[index - 1]![1], span[1]] : [span[0], spans[index + 1]![0]];
    return text.slice(0, from) + text.slice(to);
  }

  let start = lineStart(text, span[0]);
  const indent = span[0] - start;
  // Comments right above an entry describe it. Above the first one they may describe the list.
  while (index > 0 && start > 0) {
    const previous = lineStart(text, start - 1);
    if (!/^\s*#/.test(text.slice(previous, start))) break;
    start = previous;
  }
  let end = blockEnd(text, span[1], indent + 1);
  if (index < spans.length - 1) {
    // Take the blank lines after the entry along, so the ones before it stay as separator.
    while (end < text.length && text.slice(end, nextLine(text, end)).trim() === "") {
      end = nextLine(text, end);
    }
  } else {
    while (start > 0 && text.slice(lineStart(text, start - 1), start).trim() === "") {
      start = lineStart(text, start - 1);
    }
  }
  return text.slice(0, start) + text.slice(end);
}

export type JsonPath = readonly (string | number)[];

export interface JsonNode {
  path: JsonPath;
  kind: "object" | "array" | "string" | "number" | "boolean" | "null";
  /** The value of a scalar. */
  value: unknown;
  /** The object or array the node is in. */
  parent: unknown;
}

/** Parse text that holds a JSON object or list. Undefined for anything else. */
export function parseContainer(text: string): object | undefined {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text) as object;
  } catch {
    return undefined;
  }
}

/**
 * Replace values inside JSON text. Everything else keeps its bytes: number formats, the order of
 * keys and white space survive, which parsing and writing again would not guarantee.
 *
 * `edit` gets every value from the outside in, and returns JSON text to put in its place.
 */
export function editJson(text: string, edit: (node: JsonNode) => string | undefined): string {
  const root: unknown = JSON.parse(text);
  let position = 0;
  let output = "";
  let copied = 0;

  const skipSpace = (): void => {
    while (/\s/.test(text[position] ?? "")) position++;
  };
  const scalarEnd = (): number => {
    if (text[position] !== '"') {
      let end = position;
      while (end < text.length && !/[\s,\]}]/.test(text[end]!)) end++;
      return end;
    }
    let end = position + 1;
    for (; text[end] !== '"'; end++) if (text[end] === "\\") end++;
    return end + 1;
  };
  const kindOf = (value: unknown): JsonNode["kind"] =>
    value === null ? "null" : (typeof value as "string" | "number" | "boolean");

  /** Walk one value. `active` is false inside a value that was replaced as a whole. */
  const walk = (path: JsonPath, parsed: unknown, parent: unknown, active: boolean): void => {
    skipSpace();
    const start = position;
    const opening = text[position];
    if (opening !== "{" && opening !== "[") {
      position = scalarEnd();
      // Read from the text: of keys that occur twice, the parsed data only has the last.
      const value: unknown = JSON.parse(text.slice(start, position));
      if (active) replace(start, edit({ path, kind: kindOf(value), value, parent }));
      return;
    }
    const kind = opening === "{" ? "object" : "array";
    const replacement = active ? edit({ path, kind, value: undefined, parent }) : undefined;
    const inner = active && replacement === undefined;
    position++;
    for (let index = 0; ; index++) {
      skipSpace();
      if (text[position] === "}" || text[position] === "]") break;
      if (text[position] === ",") {
        position++;
        skipSpace();
      }
      let key: string | number = index;
      if (kind === "object") {
        const keyStart = position;
        position = scalarEnd();
        key = JSON.parse(text.slice(keyStart, position)) as string;
        skipSpace();
        position++;
      }
      const child = (parsed as Record<string | number, unknown> | undefined)?.[key];
      walk([...path, key], child, parsed, inner);
    }
    position++;
    replace(start, replacement);
  };
  const replace = (start: number, replacement: string | undefined): void => {
    if (replacement === undefined) return;
    output += text.slice(copied, start) + replacement;
    copied = position;
  };

  walk([], root, undefined, true);
  return output + text.slice(copied);
}

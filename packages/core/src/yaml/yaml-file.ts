import {
  type Document,
  LineCounter,
  type Node,
  type Pair,
  isAlias,
  isCollection,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
} from "yaml";
import type { Issue, LocatedIssue } from "../issues.js";
import { LamError } from "../errors/lam-error.js";
import type { DataPath } from "../util/data.js";

/** A parsed YAML file that can map data paths back to source positions. */
export class YamlFile {
  readonly path: string;
  readonly text: string;
  readonly document: Document.Parsed;
  readonly #lines = new LineCounter();

  constructor(path: string, text: string) {
    this.path = path;
    this.text = text;
    this.document = parseDocument(text, {
      lineCounter: this.#lines,
      prettyErrors: false,
      // Otherwise Node.js prints a warning about keys that are maps. The schema rejects them anyway.
      logLevel: "error",
    });
  }

  /** Syntax errors, plus duplicate keys, which leave the rest of the file usable. */
  syntaxIssues(): LocatedIssue[] {
    const { errors, warnings } = this.document;
    return [...errors, ...warnings].map((error) => {
      const duplicate = error.code === "DUPLICATE_KEY";
      const word = /^[^\s:]+/.exec(this.text.slice(error.pos[0]))?.[0];
      return {
        code: duplicate ? "LAM_E_YAML_DUPLICATE_KEY" : "LAM_E_YAML_SYNTAX",
        severity: "error",
        message: duplicate ? `duplicate key \`${word}\`` : error.message,
        path: [],
        ...this.#position(error.pos[0]),
      };
    });
  }

  /** The content as plain data. Throws a LamError when aliases expand without bound. */
  toData(): unknown {
    try {
      return this.document.toJS({ maxAliasCount: 100 });
    } catch (error) {
      throw new LamError("LAM_E_YAML_SYNTAX", `${this.path}: ${(error as Error).message}`, {
        cause: error,
      });
    }
  }

  locate(issue: Issue): LocatedIssue {
    return { ...issue, ...this.#position(this.#offsetOf(issue.path, issue.at ?? "value")) };
  }

  /** Follow a path as far as it exists. Aliases are resolved. */
  find(path: DataPath): { node: Node | null; pair?: Pair; depth: number } {
    let node: Node | null = this.document.contents;
    let pair: Pair | undefined;
    let depth = 0;
    for (const segment of path) {
      if (isAlias(node)) node = node.resolve(this.document) ?? null;
      if (isMap(node)) {
        const next: Pair | undefined = node.items.find(
          (item) => isPair(item) && keyText(item) === String(segment),
        );
        if (!next) break;
        pair = next;
        node = (next.value as Node | null) ?? null;
      } else if (isSeq(node) && typeof segment === "number" && node.items[segment]) {
        node = node.items[segment] as Node;
        pair = undefined;
      } else break;
      depth++;
    }
    return pair ? { node, pair, depth } : { node, depth };
  }

  #offsetOf(path: DataPath, at: "key" | "value"): number {
    const { node, pair, depth } = this.find(path);
    const keyOffset = pair ? (pair.key as Node).range?.[0] : undefined;
    const valueOffset = node?.range?.[0];
    // A missing entry is reported at its parent's name, and so is anything about a whole block.
    const useKey = at === "key" || depth < path.length || isCollection(node) || !hasText(node);
    return (useKey ? (keyOffset ?? valueOffset) : valueOffset) ?? keyOffset ?? 0;
  }

  #position(offset: number): { file: string; line: number; col: number } {
    const { line, col } = this.#lines.linePos(offset);
    // An empty file has no lines yet.
    return { file: this.path, line: Math.max(line, 1), col: Math.max(col, 1) };
  }
}

function hasText(node: Node | null): boolean {
  return node !== null && !(isScalar(node) && node.range && node.range[0] === node.range[1]);
}

export function keyText(pair: Pair): string {
  const key: unknown = pair.key;
  return String(isScalar(key) ? key.value : key);
}

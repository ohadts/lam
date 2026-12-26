import Handlebars from "handlebars";
import { LamError } from "../errors/lam-error.js";
import { type Evaluated, type Scope, evaluateExpression } from "../interpolation/evaluate.js";
import { type PathSegment, parseTemplate } from "../interpolation/parser.js";
import { isRecord } from "../util/data.js";

type Program = hbs.AST.Program;
type Expression = hbs.AST.Expression;

const HELPERS = "each, if, unless, json, eq";

/** Values of `${…}` stand in the template as these private-use characters while it is rendered. */
const TOKEN = /\uE000(\d+)\uE001/g;

function invalid(message: string, node?: hbs.AST.Node): LamError {
  const line = node ? `line ${node.loc.start.line}: ` : "";
  return new LamError("LAM_E_TEMPLATE_INVALID", `${line}${message}`);
}

/**
 * Render a file template: first `${…}`, then Handlebars (specs/04 §2). Values are inserted as they
 * are, without HTML escaping, and are never themselves read as template code.
 *
 * Only Handlebars' parser is used. Its runtime compiles templates into JavaScript, which lamctl
 * avoids for manifests from other people, and silently ignores inputs that do not exist.
 */
export function renderTemplate(text: string, scope: Scope): Evaluated {
  const values: Evaluated[] = [];
  let source = "";
  for (const part of parseTemplate(text)) {
    if (typeof part === "string") source += part;
    else {
      const result = evaluateExpression(part, scope);
      if (insideMustache(source)) source += toText(result.value);
      else source += `\uE000${values.length}\uE001`;
      values.push(result);
    }
  }

  let program: Program;
  try {
    program = Handlebars.parse(source);
  } catch (error) {
    // The message of the parser quotes the template, which may contain a secret by now.
    const line = /line (\d+)/.exec((error as Error).message)?.[1];
    throw invalid(`the template is malformed${line === undefined ? "" : ` near line ${line}`}`);
  }
  const renderer = new Renderer(scope);
  const output = renderer.program(program, { value: undefined, path: [], secret: false, data: {} });
  return {
    value: output.replace(TOKEN, (token, index: string) => {
      const result = values[Number(index)];
      return result ? toText(result.value) : token;
    }),
    secret: renderer.secret || values.some((value) => value.secret),
  };
}

function toText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Whether text ends within an open `{{…}}`. `\{{` is literal, `\\{{` is not. */
function insideMustache(text: string): boolean {
  let open = false;
  for (const match of text.matchAll(/(\\*)\{\{|\}\}/g)) {
    if (match[0] === "}}") open = false;
    else open = match[1] !== "\\";
  }
  return open;
}

interface Frame {
  /** The current `this`. Undefined at the top, where names are looked up in the scope. */
  value: unknown;
  /** Where the value came from, when it is a plain path. Tells whether it is secret. */
  path: PathSegment[] | undefined;
  secret: boolean;
  data: Readonly<Record<string, unknown>>;
  names?: Readonly<Record<string, Frame>>;
  parent?: Frame;
}

interface Result {
  value: unknown;
  secret: boolean;
  path?: PathSegment[] | undefined;
}

class Renderer {
  readonly #scope: Scope;
  /** Whether a secret went into the output, or into a condition that shaped it. */
  secret = false;

  constructor(scope: Scope) {
    this.#scope = scope;
  }

  program(program: Program | undefined, frame: Frame): string {
    return (program?.body ?? []).map((node) => this.#statement(node, frame)).join("");
  }

  #statement(node: hbs.AST.Statement, frame: Frame): string {
    switch (node.type) {
      case "ContentStatement":
        return (node as hbs.AST.ContentStatement).value;
      case "CommentStatement":
        return "";
      case "MustacheStatement":
        return this.#mustache(node as hbs.AST.MustacheStatement, frame);
      case "BlockStatement":
        return this.#block(node as hbs.AST.BlockStatement, frame);
      default:
        throw invalid("partials and decorators are not supported", node);
    }
  }

  #mustache(node: hbs.AST.MustacheStatement, frame: Frame): string {
    const call = helperName(node.path);
    const isHelper = call !== undefined && (call === "json" || call === "eq");
    if (!isHelper && node.params.length > 0) throw unknownHelper(node.path, node);
    const { value } = isHelper
      ? this.#helper(call, node.params, node.hash, frame, node)
      : this.#evaluate(node.path, frame);
    if (value === undefined || value === null) {
      throw invalid(`\`${nameOf(node.path)}\` has no value`, node);
    }
    if (typeof value === "object") {
      throw invalid(`\`${nameOf(node.path)}\` is a list or object; use {{json …}}`, node);
    }
    return toText(value);
  }

  #block(node: hbs.AST.BlockStatement, frame: Frame): string {
    const name = helperName(node.path);
    if (name !== "each" && name !== "if" && name !== "unless") throw unknownHelper(node.path, node);
    rejectHash(node.hash, node);
    const [input] = node.params;
    if (!input || node.params.length > 1) throw invalid(`{{#${name}}} takes one value`, node);
    const result = this.#evaluate(input, frame);
    if (name !== "each") {
      const met = isTruthy(result.value) === (name === "if");
      return this.program(met ? node.program : node.inverse, frame);
    }
    return this.#each(node, result, frame);
  }

  #each(node: hbs.AST.BlockStatement, list: Result, frame: Frame): string {
    const { value } = list;
    const entries: [string | number, unknown][] = Array.isArray(value)
      ? [...value.entries()]
      : isRecord(value)
        ? Object.entries(value)
        : [];
    if (value !== null && typeof value !== "object") {
      throw invalid(`{{#each ${nameOf(node.params[0]!)}}} needs a list or object`, node);
    }
    if (entries.length === 0) return this.program(node.inverse, frame);
    const names = node.program.blockParams ?? [];
    return entries
      .map(([key, item], index) => {
        const data = {
          key,
          index,
          first: index === 0,
          last: index === entries.length - 1,
        };
        const path = list.path && [...list.path, key];
        const inner: Frame = { value: item, path, secret: list.secret, data, parent: frame };
        const [itemName, keyName] = names;
        inner.names = {
          ...frame.names,
          ...(itemName === undefined ? {} : { [itemName]: inner }),
          ...(keyName === undefined
            ? {}
            : { [keyName]: { value: key, path: undefined, secret: false, data: {} } }),
        };
        return this.program(node.program, inner);
      })
      .join("");
  }

  #helper(
    name: "json" | "eq",
    params: readonly Expression[],
    hash: hbs.AST.Hash | undefined,
    frame: Frame,
    node: hbs.AST.Node,
  ): Result {
    rejectHash(hash, node);
    const count = name === "json" ? 1 : 2;
    if (params.length !== count) {
      throw invalid(`helper \`${name}\` takes ${count === 1 ? "one value" : "two values"}`, node);
    }
    const results = params.map((param) => this.#evaluate(param, frame));
    const secret = results.some((result) => result.secret);
    const [a, b] = results;
    return { value: name === "json" ? JSON.stringify(a!.value) : a!.value === b!.value, secret };
  }

  #evaluate(node: Expression, frame: Frame): Result {
    const result = this.#resolve(node, frame);
    this.secret ||= result.secret;
    return result;
  }

  #resolve(node: Expression, frame: Frame): Result {
    switch (node.type) {
      case "StringLiteral":
      case "NumberLiteral":
      case "BooleanLiteral":
        return { value: (node as hbs.AST.StringLiteral).value, secret: false };
      case "NullLiteral":
        return { value: null, secret: false };
      case "SubExpression": {
        const { path, params, hash } = node as hbs.AST.SubExpression;
        const name = helperName(path);
        if (name !== "json" && name !== "eq") throw unknownHelper(path, node);
        return this.#helper(name, params, hash, frame, node);
      }
      case "PathExpression":
        return this.#path(node as hbs.AST.PathExpression, frame);
      default:
        throw invalid("unsupported expression", node);
    }
  }

  #path(node: hbs.AST.PathExpression, start: Frame): Result {
    let frame = start;
    for (let depth = 0; depth < node.depth; depth++) {
      if (!frame.parent) throw invalid(`\`${node.original}\` goes above the top level`, node);
      frame = frame.parent;
    }
    const parts = node.parts.map((part) => (/^\d+$/.test(part) ? Number(part) : part));
    const [first, ...rest] = parts;
    const unresolved = () => invalid(`\`${node.original}\` does not exist`, node);
    if (node.data) {
      if (first === "root") return this.#fromScope(rest, unresolved);
      const value = parts.length === 1 ? frame.data[String(first)] : undefined;
      if (value === undefined) throw unresolved();
      return { value, secret: false };
    }
    const named = typeof first === "string" && node.depth === 0 && !isThis(node);
    const alias =
      named && frame.names && Object.hasOwn(frame.names, first) ? frame.names[first] : undefined;
    if (alias) return this.#inside(alias, rest, unresolved);
    if (frame.parent === undefined) return this.#fromScope(parts, unresolved);
    return this.#inside(frame, parts, unresolved);
  }

  #fromScope(parts: PathSegment[], unresolved: () => LamError): Result {
    const known = parts.length > 0 && this.#scope.roots.includes(String(parts[0]));
    const result = known ? this.#scope.lookup(parts) : undefined;
    if (result?.value === undefined) throw unresolved();
    return { ...result, path: parts };
  }

  #inside(frame: Frame, parts: PathSegment[], unresolved: () => LamError): Result {
    // Going back to the scope tells whether this particular field is secret or merely unset.
    if (frame.path) return this.#fromScope([...frame.path, ...parts], unresolved);
    let { value } = frame;
    for (const part of parts) {
      if (typeof value !== "object" || value === null || !Object.hasOwn(value, part)) {
        throw unresolved();
      }
      value = (value as Record<PathSegment, unknown>)[part];
    }
    return { value, secret: frame.secret };
  }
}

/** The name when an expression is a plain identifier, as helper calls are. */
function helperName(node: Expression): string | undefined {
  if (node.type !== "PathExpression") return undefined;
  const { data, depth, parts, original } = node as hbs.AST.PathExpression;
  return !data && depth === 0 && parts.length === 1 && parts[0] === original ? original : undefined;
}

function isThis(node: hbs.AST.PathExpression): boolean {
  return /^(this\b|\.)/.test(node.original);
}

function nameOf(node: Expression): string {
  return node.type === "PathExpression" ? (node as hbs.AST.PathExpression).original : "expression";
}

function unknownHelper(path: Expression, node: hbs.AST.Node): LamError {
  return invalid(`\`${nameOf(path)}\` is not a helper; available: ${HELPERS}`, node);
}

function rejectHash(hash: hbs.AST.Hash | undefined, node: hbs.AST.Node): void {
  if (hash && hash.pairs.length > 0) throw invalid("named arguments are not supported", node);
}

/** Like Handlebars: empty text and lists, zero, false and missing values are not true. */
function isTruthy(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

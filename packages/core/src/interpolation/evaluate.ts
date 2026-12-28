import { LamError } from "../errors/lam-error.js";
import { getIn, isRecord, setOwn } from "../util/data.js";
import { suggestionHint } from "../util/suggest.js";
import { applyFilter } from "./filters.js";
import { type Expression, type PathSegment, formatReference, parseTemplate } from "./parser.js";

/** A value together with whether any secret went into it. */
export interface Evaluated {
  value: unknown;
  secret: boolean;
}

/** Supplies the values expressions refer to. */
export interface Scope {
  /** Names a path may start with. */
  readonly roots: readonly string[];
  /** The value at a path whose root is one of `roots`, or undefined when there is none. */
  lookup(path: readonly PathSegment[]): Evaluated | undefined;
}

/** Scope over plain data. `isSecret` marks paths whose value must be masked in output. */
export function dataScope(
  data: Readonly<Record<string, unknown>>,
  isSecret: (path: readonly PathSegment[]) => boolean = () => false,
): Scope {
  return {
    roots: Object.keys(data),
    lookup(path) {
      const value = getIn(data, path);
      return value === undefined ? undefined : { value, secret: isSecret(path) };
    },
  };
}

export function evaluateExpression(expression: Expression, scope: Scope): Evaluated {
  // Report the first alternative: later ones are only fallbacks.
  let missing: readonly PathSegment[] | undefined;
  for (const operand of expression.alternatives) {
    let result: Evaluated | undefined;
    if (operand.type === "literal") result = { value: operand.value, secret: false };
    else {
      const [root] = operand.path;
      if (!scope.roots.includes(String(root))) throw unknownRoot(String(root), scope.roots);
      result = scope.lookup(operand.path);
      missing ??= operand.path;
    }
    if (result?.value === undefined || result.value === null) continue;
    return expression.filters.reduce<Evaluated>(
      ({ value, secret }, filter) => ({ value: applyFilter(filter, value), secret }),
      result,
    );
  }
  throw new LamError(
    "LAM_E_INTERPOLATION_UNRESOLVED",
    `${expression.source} has no value${missing ? ` (\`${formatReference(missing)}\` is not set)` : ""}`,
  );
}

export function unknownRoot(root: string, roots: readonly string[]): LamError {
  return new LamError("LAM_E_INTERPOLATION_UNKNOWN_ROOT", `\`${root}\` is not available here`, {
    hint: suggestionHint(root, roots, "roots"),
  });
}

function toText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/**
 * Evaluate a string. When it consists of exactly one expression the value keeps its type,
 * otherwise everything is joined into text, with lists and objects as JSON.
 */
export function evaluate(text: string, scope: Scope): Evaluated {
  const parts = parseTemplate(text);
  const [only] = parts;
  if (parts.length === 1 && typeof only === "object") return evaluateExpression(only, scope);
  let value = "";
  let secret = false;
  for (const part of parts) {
    if (typeof part === "string") value += part;
    else {
      const result = evaluateExpression(part, scope);
      value += toText(result.value);
      secret ||= result.secret;
    }
  }
  return { value, secret };
}

/** Evaluate every string inside a value. Keys of mappings are left alone. */
export function evaluateDeep(value: unknown, scope: Scope): Evaluated {
  if (typeof value === "string") return evaluate(value, scope);
  if (Array.isArray(value)) {
    const items = value.map((item) => evaluateDeep(item, scope));
    return { value: items.map((item) => item.value), secret: items.some((item) => item.secret) };
  }
  if (isRecord(value)) {
    const copy: Record<string, unknown> = {};
    let secret = false;
    for (const [key, child] of Object.entries(value)) {
      const result = evaluateDeep(child, scope);
      setOwn(copy, key, result.value);
      secret ||= result.secret;
    }
    return { value: copy, secret };
  }
  return { value, secret: false };
}

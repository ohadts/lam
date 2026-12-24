import type { DataPath } from "../util/data.js";
import { isRecord } from "../util/data.js";
import { type Expression, type PathSegment, parseTemplate } from "./parser.js";

/** Every string inside a value, with its location. */
export function* stringsIn(value: unknown, base: DataPath = []): Generator<[DataPath, string]> {
  if (typeof value === "string") yield [base, value];
  else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* stringsIn(item, [...base, index]);
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) yield* stringsIn(item, [...base, key]);
  }
}

export function expressionsIn(text: string): Expression[] {
  return parseTemplate(text).filter((part) => typeof part === "object");
}

/** Paths a string refers to, in order, including those used as fallbacks. */
export function referencesIn(text: string): PathSegment[][] {
  return expressionsIn(text).flatMap(({ alternatives }) =>
    alternatives.flatMap((operand) => (operand.type === "path" ? [operand.path] : [])),
  );
}

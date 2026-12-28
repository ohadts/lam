import type { z } from "zod";
import { type LamErrorCode, isLamErrorCode } from "./errors/codes.js";
import { LamError } from "./errors/lam-error.js";
import { type DataPath, formatPath } from "./util/data.js";

/** One problem found in a file. Validation collects all of them instead of stopping early. */
export interface Issue {
  code: LamErrorCode;
  severity: "error" | "warning";
  message: string;
  hint?: string;
  /** Where in the data the problem is. */
  path: DataPath;
  /** `key` when the name of the entry is at fault, `value` (default) when its content is. */
  at?: "key" | "value";
}

/** An issue with its position in the source file. Lines and columns start at 1. */
export interface LocatedIssue extends Issue {
  file: string;
  line: number;
  col: number;
}

export function hasErrors(issues: readonly Issue[]): boolean {
  return issues.some((issue) => issue.severity === "error");
}

export function formatIssue(issue: LocatedIssue): string {
  return `${issue.file}:${issue.line}:${issue.col}: ${issue.code}: ${issue.message}`;
}

/** Combine the errors of a file into the one error a command fails with. */
export function issuesToError(issues: readonly LocatedIssue[], subject: string): LamError {
  const errors = issues.filter((issue) => issue.severity === "error");
  const [first] = errors;
  if (!first) return new LamError("LAM_E_INTERNAL", `${subject}: no errors to report`);
  const sameCode = errors.every((issue) => issue.code === first.code);
  const hint = errors.length === 1 ? first.hint : undefined;
  return new LamError(
    sameCode ? first.code : "LAM_E_VALIDATION",
    [
      `${subject} has ${errors.length} ${errors.length === 1 ? "problem" : "problems"}`,
      ...errors.map((issue) => `  ${formatIssue(issue)}`),
    ].join("\n"),
    { details: issues, ...(hint === undefined ? {} : { hint }) },
  );
}

type ZodIssue = z.core.$ZodIssue;

const KEY_SEPARATOR = "\n";
const FIELD_SEPARATOR = "\t";

interface PackedMessage {
  message: string;
  hint?: string;
  code?: LamErrorCode;
}

/**
 * zod reports all unknown keys of an object as one issue with one string. `strict()` packs a
 * message, hint and code per key into that string, and `fromZodIssues` unpacks them.
 */
export function packKeyMessages(messages: readonly PackedMessage[]): string {
  return messages
    .map(({ message, hint = "", code = "" }) => [message, hint, code].join(FIELD_SEPARATOR))
    .join(KEY_SEPARATOR);
}

function unpackKeyMessage(text: string): PackedMessage {
  const [message = "", hint, code] = text.split(FIELD_SEPARATOR);
  return { message, ...(hint ? { hint } : {}), ...(isLamErrorCode(code) ? { code } : {}) };
}

/** Translate zod's issues into ours, relative to `base`. */
export function fromZodIssues(issues: readonly ZodIssue[], base: DataPath = []): Issue[] {
  return issues.flatMap((issue) => fromZodIssue(issue, base));
}

function fromZodIssue(issue: ZodIssue, base: DataPath): Issue[] {
  const path = [...base, ...(issue.path as (string | number)[])];
  const make = (text: string, code: LamErrorCode = "LAM_E_SCHEMA_INVALID"): Issue => ({
    code,
    severity: "error",
    message: text,
    path,
  });

  switch (issue.code) {
    case "unrecognized_keys": {
      const texts = issue.message.split(KEY_SEPARATOR);
      return issue.keys.map((key, index) => ({
        ...make(`unknown field \`${key}\``, "LAM_E_KEY_UNKNOWN"),
        ...unpackKeyMessage(texts[index] ?? ""),
        path: [...path, key],
        at: "key",
      }));
    }
    case "invalid_key":
      return fromZodIssues(issue.issues, path).map((nested) => ({ ...nested, path, at: "key" }));
    case "invalid_union": {
      const branch = bestBranch(issue.errors);
      if (branch) return fromZodIssues(branch, path);
      const expected = issue.errors.flatMap((errors) => {
        const [first] = errors;
        return first?.code === "invalid_type" ? [first.expected] : [];
      });
      return [
        make(
          expected.length > 0
            ? `expected ${[...new Set(expected)].join(" or ")}`
            : issue.message.toLowerCase(),
        ),
      ];
    }
    case "custom": {
      const params = issue.params ?? {};
      const code = isLamErrorCode(params.code) ? params.code : "LAM_E_SCHEMA_INVALID";
      const hint = typeof params.hint === "string" ? { hint: params.hint } : {};
      return [{ ...make(issue.message, code), ...hint }];
    }
    case "invalid_type": {
      if (issue.message.endsWith("received undefined")) {
        return [make(`required field \`${formatPath(path)}\` is missing`)];
      }
      return [make(issue.message.replace(/^Invalid input: /, ""))];
    }
    default:
      return [make(issue.message.replace(/^Invalid (input|option): /, ""))];
  }
}

/**
 * Pick the union member the user most likely meant: one that accepted the kind of value and only
 * complained about its content. Undefined when every member rejected the value outright.
 */
function bestBranch(branches: readonly (readonly ZodIssue[])[]): readonly ZodIssue[] | undefined {
  return branches
    .filter((issues) => !issues.some((issue) => issue.path.length === 0 && isKindMismatch(issue)))
    .sort((a, b) => a.length - b.length)[0];
}

function isKindMismatch(issue: ZodIssue): boolean {
  return issue.code === "invalid_type" || issue.code === "invalid_value";
}

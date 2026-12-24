import { ERROR_CODES, type ExitCode, type LamErrorCode } from "./codes.js";

export interface LamErrorOptions {
  /** One actionable line. Defaults to the hint in the catalogue. */
  hint?: string;
  /** Shown with --debug or --json. Must not contain secrets. */
  details?: unknown;
  cause?: unknown;
}

/** The only kind of error a user should see (specs/06 §3). */
export class LamError extends Error {
  override readonly name = "LamError";
  readonly code: LamErrorCode;
  readonly exitCode: ExitCode;
  readonly hint: string;
  readonly details?: unknown;

  constructor(code: LamErrorCode, message: string, options: LamErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.exitCode = ERROR_CODES[code].exitCode;
    this.hint = options.hint ?? ERROR_CODES[code].hint;
    if (options.details !== undefined) this.details = options.details;
  }
}

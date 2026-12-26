import { LamError } from "@lam/core";
import { REASONS } from "./reasons.js";

export interface Output {
  write(text: string): unknown;
  isTTY?: boolean | undefined;
}

export interface ReporterOptions {
  stdout: Output;
  stderr: Output;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  /** Show stack traces. */
  debug: boolean;
  color: boolean;
  unicode: boolean;
}

export type LogEntry = Record<string, unknown> & { event: string };

/** The only place that prints (specs/06 §4). Results go to stdout, everything else to stderr. */
export class Reporter {
  readonly #options: ReporterOptions;
  /** What happened, for the debug log. */
  readonly entries: (LogEntry & { time: string })[] = [];
  #stdoutReserved = false;

  constructor(options: ReporterOptions) {
    this.#options = options;
  }

  /** For commands that are steps of another one: progress is shown, results are not. */
  nested(): Reporter {
    const stdout: Output = { write: () => undefined };
    return new Reporter({ ...this.#options, stdout, json: false, quiet: !this.#options.verbose });
  }

  /** For work in the background of a picture on the screen. Only the debug log hears of it. */
  silent(): Reporter {
    const nothing: Output = { write: () => undefined };
    const reporter = new Reporter({ ...this.#options, stdout: nothing, stderr: nothing });
    reporter.log = (entry) => this.log(entry);
    return reporter;
  }

  get json(): boolean {
    return this.#options.json;
  }

  get quiet(): boolean {
    return this.#options.quiet;
  }

  /** From now on, leave standard output to the program that this command runs. */
  reserveStdout(): void {
    this.#stdoutReserved = true;
  }

  log(entry: LogEntry): void {
    this.entries.push({ time: new Date().toISOString(), ...entry });
  }

  /** Print the result of a command: `data` with --json, otherwise `text`. Call it once. */
  result(data: unknown, text: string): void {
    const { stdout, json } = this.#options;
    if (json) stdout.write(`${JSON.stringify(data, null, 2)}\n`);
    else if (text !== "") stdout.write(`${text}\n`);
  }

  /** Print one item of a stream: a line of JSON with --json, otherwise `text`. */
  stream(data: unknown, text: string): void {
    this.#options.stdout.write(`${this.#options.json ? JSON.stringify(data) : text}\n`);
  }

  /** Confirm something a command did. Not shown with --quiet or --json. */
  success(text: string): void {
    this.log({ event: "success", text });
    if (this.#options.json || this.#options.quiet) return;
    const output = this.#stdoutReserved ? this.#options.stderr : this.#options.stdout;
    output.write(`${this.paint(32, this.#options.unicode ? "✔" : "v")} ${text}\n`);
  }

  /** Symbol for the result of a check. */
  mark(status: "pass" | "warn" | "fail"): string {
    const { unicode } = this.#options;
    if (status === "pass") return this.paint(32, unicode ? "✔" : "v");
    return status === "warn" ? this.paint(33, "!") : this.paint(31, unicode ? "✖" : "x");
  }

  notice(text: string): void {
    this.log({ event: "notice", text });
    if (!this.#options.quiet) this.#options.stderr.write(`${text}\n`);
  }

  warn(text: string): void {
    this.log({ event: "warning", text });
    this.#options.stderr.write(`${this.paint(33, "warning:")} ${text}\n`);
  }

  detail(text: string): void {
    this.log({ event: "detail", text });
    if (this.#options.verbose) this.#options.stderr.write(`${text}\n`);
  }

  /** Report the error a command fails with and return its exit code. */
  fail(error: unknown): number {
    const known =
      error instanceof LamError
        ? error
        : new LamError("LAM_E_INTERNAL", error instanceof Error ? error.message : String(error));
    const { code, message, hint, details, exitCode } = known;
    const stack = error instanceof Error ? error.stack : undefined;
    this.log({ event: "error", code, message, stack });
    const { stdout, stderr, json, debug, unicode } = this.#options;
    if (json) {
      const body = { code, message, hint, ...(details === undefined ? {} : { details }) };
      stdout.write(`${JSON.stringify({ error: body }, null, 2)}\n`);
    } else {
      stderr.write(`${this.paint(31, unicode ? "✖" : "x")} ${code}: ${message}\n`);
      const reason = REASONS[code];
      if (reason !== undefined) stderr.write(`  ${this.paint(2, "why: ")} ${reason}\n`);
      stderr.write(`  ${this.paint(2, "hint:")} ${hint}\n`);
    }
    if (debug && stack) stderr.write(`${stack}\n`);
    return exitCode;
  }

  /** Color text with an ANSI style, when colors are on. */
  paint(style: number, text: string): string {
    return this.#options.color ? `\u001B[${style}m${text}\u001B[0m` : text;
  }
}

/** Align rows in columns. */
export function table(header: string[], rows: string[][]): string {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  return [header.map((title) => title.toUpperCase()), ...rows]
    .map((row) =>
      row
        .map((cell, column) => cell.padEnd(widths[column]!))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/** Whether the terminal can show ✔ and ✖. Legacy Windows consoles cannot (specs/06 §2). */
export function supportsUnicode(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (platform !== "win32") return env.TERM !== "linux";
  return Boolean(env.WT_SESSION ?? env.TERM_PROGRAM ?? env.TERM ?? env.ConEmuTask);
}

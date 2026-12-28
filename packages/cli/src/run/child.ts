import { execFile } from "node:child_process";
import { constants } from "node:os";
import { LamError } from "@lam/core";
import { type Options, execa } from "execa";

export type ForwardedSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

/** Receive the signals sent to this process instead of cancelling. Returns how to stop that. */
export type InterceptSignals = (handler: (signal: ForwardedSignal) => void) => () => void;

export interface ChildOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  /** The complete environment. */
  env: Readonly<Record<string, string>>;
  platform: NodeJS.Platform;
  /** Whether both processes belong to a terminal, which sends Ctrl-C to each of them. */
  interactive: boolean;
  intercept: InterceptSignals;
  /** Replaced in tests. */
  stdio?: Options["stdio"];
}

/** Run a program of the user with its own input and output, and return its exit code. */
export async function runChild(options: ChildOptions): Promise<number> {
  const { command, args, cwd, env, platform, interactive, intercept, stdio = "inherit" } = options;
  // Execa starts .cmd files through cmd.exe with every argument escaped (ADR-131).
  const child = execa(command, args, {
    cwd,
    env,
    extendEnv: false,
    stdio,
    buffer: false,
    reject: false,
    // With a hidden console of its own, the program would not notice Ctrl-C.
    windowsHide: false,
  });
  const release = intercept((signal) => {
    forwardSignal({ signal, platform, interactive, child, killTree });
  });
  try {
    const { exitCode, signal, originalMessage } = await child;
    if (exitCode !== undefined) return exitCode;
    if (signal !== undefined) return 128 + (constants.signals[signal] ?? 0);
    throw new LamError("LAM_E_COMMAND_FAILED", `cannot run ${command}: ${originalMessage}`);
  } finally {
    release();
  }
}

/** Pass a signal on to the program. lamctl itself keeps waiting, because the program decides. */
export function forwardSignal(input: {
  signal: ForwardedSignal;
  platform: NodeJS.Platform;
  interactive: boolean;
  child: { pid?: number | undefined; kill: (signal: ForwardedSignal) => boolean };
  killTree: (pid: number) => void;
}): void {
  const { signal, platform, interactive, child, killTree } = input;
  // The terminal has already told the program. Many programs quit at once on a second Ctrl-C.
  if (signal === "SIGINT" && interactive) return;
  if (platform !== "win32") child.kill(signal);
  // Windows has no signals. Killing only the program would leave behind what a .cmd file started.
  else if (child.pid !== undefined) killTree(child.pid);
}

/** End a process and everything it started, on Windows. */
export function killTree(pid: number): void {
  execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => undefined);
}

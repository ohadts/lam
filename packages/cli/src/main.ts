import { resolve } from "node:path";
import { catalogDir } from "@lam/catalog";
import { type Environment, LamError, SocketPortProbe, pathKind } from "@lam/core";
import { CommanderError } from "commander";
import type { Services } from "./context.js";
import { writeDebugLog } from "./debug-log.js";
import { imageSource } from "./images.js";
import { createProgram } from "./program.js";
import { type Output, Reporter, supportsUnicode } from "./reporter.js";
import { readExcludedPorts } from "./run/excluded-ports.js";

export interface MainOptions {
  /** Arguments after `lam`. */
  args: readonly string[];
  cwd: string;
  env: Environment;
  platform: NodeJS.Platform;
  arch: string;
  stdout: Output;
  stderr: Output;
  /** Replaces parts of the outside world in tests. */
  services?: Partial<Services>;
}

const ARCHITECTURES: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };

/** Run one command line and return the exit code. Never throws and never exits the process. */
export async function main(options: MainOptions): Promise<number> {
  const { args, env, platform, stdout, stderr } = options;
  const end = args.indexOf("--");
  const flags = end < 0 ? args : args.slice(0, end);
  const has = (...names: string[]): boolean => names.some((name) => flags.includes(name));
  const reporter = new Reporter({
    stdout,
    stderr,
    // Read directly from the arguments, so that errors about the arguments follow them too.
    json: has("--json"),
    quiet: has("-q", "--quiet"),
    verbose: has("-v", "--verbose", "--debug"),
    debug: has("--debug"),
    color: Boolean(stdout.isTTY && stderr.isTTY) && !env.NO_COLOR && !has("--no-color"),
    unicode: supportsUnicode(platform, env),
  });
  let cwd = options.cwd;
  const program = createProgram(async (globalFlags, name, action) => {
    reporter.log({ event: "command", name });
    cwd = resolve(options.cwd, globalFlags.cwd ?? ".");
    if ((await pathKind(cwd)) !== "directory") {
      throw new LamError("LAM_E_USAGE", `${cwd} is not a folder`, {
        hint: "check the value of -C",
      });
    }
    const services: Services = {
      catalogDir: catalogDir(),
      images: imageSource(env),
      probe: new SocketPortProbe(() => readExcludedPorts(platform)),
      platform: `linux/${ARCHITECTURES[options.arch] ?? options.arch}`,
      ...options.services,
    };
    await action({ cwd, env, flags: globalFlags, reporter, services });
  });
  for (const command of [program, ...program.commands]) {
    command.configureOutput({
      writeOut: (text) => stdout.write(text),
      // Commander's own error lines are replaced by ours.
      writeErr: () => undefined,
    });
  }

  let exitCode = 0;
  try {
    if (args.length === 0) program.outputHelp();
    else await program.parseAsync([...args], { from: "user" });
  } catch (error) {
    if (!(error instanceof CommanderError)) exitCode = reporter.fail(error);
    else if (error.code === "commander.help") program.outputHelp();
    else if (error.exitCode !== 0) {
      const message = error.message.replace(/^error: /, "").replace(/\n\(/, " (");
      exitCode = reporter.fail(new LamError("LAM_E_USAGE", message));
    }
  }
  if (has("--debug")) {
    try {
      await writeDebugLog(cwd, reporter);
    } catch (error) {
      reporter.warn(`the debug log could not be written: ${(error as Error).message}`);
    }
  }
  return exitCode;
}

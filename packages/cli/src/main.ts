import { statfs } from "node:fs/promises";
import { resolve } from "node:path";
import { RELEASE_INDEX, catalogDir } from "@lam/catalog";
import {
  EXIT,
  type Environment,
  LamError,
  SocketPortProbe,
  WireMockAdmin,
  canConnect,
  pathKind,
} from "@lam/core";
import { DockerRuntime } from "@lam/runtime-docker";
import { type Command, CommanderError } from "commander";
import { separateForeign } from "./args.js";
import type { Services } from "./context.js";
import { writeDebugLog } from "./debug-log.js";
import { terminalPrompt } from "./confirm.js";
import { fakeImageRuntime } from "./fake-images.js";
import { createProgram } from "./program.js";
import { type Output, Reporter, supportsUnicode } from "./reporter.js";
import { readExcludedPorts } from "./run/excluded-ports.js";
import { GitProgram } from "./run/git-client.js";
import { NpmProgram } from "./run/npm-client.js";
import { type InterceptSignals, runChild } from "./run/child.js";
import { terminalKeys } from "./run/keys.js";
import { openUrl } from "./run/open-url.js";

export interface MainOptions {
  /** Arguments after `lamctl`. */
  args: readonly string[];
  cwd: string;
  env: Environment;
  platform: NodeJS.Platform;
  arch: string;
  stdout: Output;
  stderr: Output;
  /** For confirmations. Without it nobody can be asked. */
  stdin?: NodeJS.ReadStream;
  /** Cancels the command. */
  signal?: AbortSignal;
  /** Hands signals to a program that runs in the foreground. */
  intercept?: InterceptSignals;
  /** Replaces parts of the outside world in tests. */
  services?: Partial<Services>;
}

const ARCHITECTURES: Readonly<Record<string, string>> = { x64: "amd64", arm64: "arm64" };

/** Run one command line and return the exit code. Never throws and never exits the process. */
export async function main(options: MainOptions): Promise<number> {
  const { env, platform, stdout, stderr, stdin, signal } = options;
  const args = separateForeign(options.args);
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
  let exitCode = 0;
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
      releaseIndex: RELEASE_INDEX,
      runtime: (own) =>
        env.LAM_RUNTIME === "fake"
          ? fakeImageRuntime(env)
          : new DockerRuntime({ env, platform, ...own }),
      git: (own) => new GitProgram({ env, ...own }),
      npm: (own) => new NpmProgram({ env, ...own }),
      mockAdmin: (base) => new WireMockAdmin(base, signal),
      probe: new SocketPortProbe(() => readExcludedPorts(platform)),
      reachable: canConnect,
      freeSpace: async (path) => {
        const { bavail, bsize } = await statfs(path);
        return bavail * bsize;
      },
      platform: `linux/${ARCHITECTURES[options.arch] ?? options.arch}`,
      ask: stdin && terminalPrompt(stdin, stderr, signal),
      ...(stdin?.isTTY && stdout === process.stdout && stdout.isTTY
        ? {
            // Only two commands need these.
            choose: async (message, options) =>
              (await import("./run/terminal.js")).terminalChoice(stdin, process.stdout)(
                message,
                options,
              ),
            keys: terminalKeys(stdin),
            screen: process.stdout,
          }
        : {}),
      tty: Boolean(stdin?.isTTY && stdout.isTTY),
      openUrl: (url) => openUrl(platform, url),
      runChild: (child) =>
        runChild({
          ...child,
          platform,
          interactive: Boolean(stdin?.isTTY || stdout.isTTY || stderr.isTTY),
          intercept: options.intercept ?? (() => () => undefined),
        }),
      ...options.services,
    };
    exitCode =
      (await action({ cwd, env, os: platform, flags: globalFlags, reporter, services, signal })) ??
      0;
  });
  for (const command of allCommands(program)) {
    command.configureOutput({
      writeOut: (text) => stdout.write(text),
      // Commander's own error lines are replaced by ours.
      writeErr: () => undefined,
    });
  }

  try {
    if (args.length === 0) program.outputHelp();
    else await program.parseAsync([...args], { from: "user" });
  } catch (error) {
    if (signal?.aborted && !(error instanceof LamError && error.code === "LAM_E_INTERRUPTED")) {
      exitCode = reporter.fail(new LamError("LAM_E_INTERRUPTED", "interrupted"));
    } else if (!(error instanceof CommanderError)) exitCode = reporter.fail(error);
    else if (error.code === "commander.help") program.outputHelp();
    else if (error.exitCode !== 0) {
      const [, message = error.message, similar] =
        /^(?:error: )?(.*?)(?:\n\(Did you mean (?:one of )?(.*)\?\))?$/s.exec(error.message) ?? [];
      const hint =
        similar === undefined
          ? {}
          : {
              hint: `did you mean ${similar
                .split(", ")
                .map((name) => `\`${name}\``)
                .join(" or ")}?`,
            };
      exitCode = reporter.fail(new LamError("LAM_E_USAGE", message, hint));
    }
  }
  if (has("--debug")) {
    try {
      await writeDebugLog(cwd, reporter);
    } catch (error) {
      reporter.warn(`the debug log could not be written: ${(error as Error).message}`);
    }
  }
  return signal?.aborted ? EXIT.interrupted : exitCode;
}

function allCommands(command: Command): Command[] {
  return [command, ...command.commands.flatMap((item) => allCommands(item))];
}

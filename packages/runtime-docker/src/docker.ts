import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { type Environment, LamError } from "@lam/core";
import { type Options, execa } from "execa";

export interface DockerOptions {
  env: Environment;
  platform: NodeJS.Platform;
  /** Cancels every running command. */
  signal?: AbortSignal | undefined;
  /** Replaced in tests. */
  exists?: (path: string) => boolean;
}

/** Places where Docker is installed without being on the PATH (specs/06 §2). */
export function dockerCandidates({ env, platform }: DockerOptions): string[] {
  if (platform === "win32") {
    return [env.ProgramFiles, env.ProgramW6432]
      .filter((dir) => dir !== undefined)
      .map((dir) => win32.join(dir, "Docker", "Docker", "resources", "bin", "docker.exe"));
  }
  const home = env.HOME ?? homedir();
  return [
    "/usr/local/bin/docker",
    "/usr/bin/docker",
    "/opt/homebrew/bin/docker",
    posix.join(home, ".docker", "bin", "docker"),
    posix.join(home, ".orbstack", "bin", "docker"),
    posix.join(home, ".rd", "bin", "docker"),
  ];
}

export interface DockerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface TryOptions {
  signal?: AbortSignal;
  timeout?: number;
  env?: Record<string, string>;
  /** Descriptors of open files. The program uses them directly, so any size and content works. */
  stdin?: number;
  stdout?: number;
}

/** Runs the Docker CLI. Arguments never pass through a shell. */
export class Docker {
  readonly #options: DockerOptions;
  #binary = "docker";

  constructor(options: DockerOptions) {
    this.#options = options;
  }

  get platform(): NodeJS.Platform {
    return this.#options.platform;
  }

  /** Options for `spawn` that also end the command with `signal`. */
  cancelledBy(signal: AbortSignal | undefined): { cancelSignal?: AbortSignal } {
    const signals = [this.#options.signal, signal].filter((item) => item !== undefined);
    return signals.length > 0 ? { cancelSignal: AbortSignal.any(signals) } : {};
  }

  /** Start a command. The caller handles its result. */
  spawn<const Extra extends Options>(args: readonly string[], options?: Extra) {
    const { env, signal } = this.#options;
    return execa(this.#binary, args, {
      env,
      extendEnv: false,
      reject: false,
      windowsHide: true,
      ...(signal ? { cancelSignal: signal } : {}),
      ...options,
    } as Extra & { reject: false });
  }

  /** Run a command to its end, whatever its exit code. */
  async try(args: readonly string[], options: TryOptions = {}): Promise<DockerResult> {
    const { signal, timeout, env, stdin = "ignore", stdout: output } = options;
    const own = this.#options.signal;
    const run = () =>
      this.spawn(args, {
        stdin,
        ...(output === undefined ? {} : { stdout: output }),
        ...this.cancelledBy(signal),
        ...(timeout === undefined ? {} : { timeout }),
        ...(env ? { env: { ...this.#options.env, ...env } } : {}),
      } as Options); // The types only know descriptor 0, but any open one works.
    let result = await run();
    if (result.code === "ENOENT" && this.#binary === "docker") {
      const exists = this.#options.exists ?? existsSync;
      const found = dockerCandidates(this.#options).find((path) => exists(path));
      if (found === undefined) throw notInstalled(this.#options.platform);
      this.#binary = found;
      result = await run();
    }
    own?.throwIfAborted();
    signal?.throwIfAborted();
    const { exitCode, stdout, stderr } = result;
    return {
      exitCode: exitCode ?? -1,
      stdout: typeof stdout === "string" ? stdout : "",
      stderr: typeof stderr === "string" ? stderr : "",
    };
  }

  /** Run a command that has to succeed, and return its output. */
  async run(args: readonly string[], options: Parameters<Docker["try"]>[1] = {}): Promise<string> {
    const { exitCode, stdout, stderr } = await this.try(args, options);
    if (exitCode === 0) return stdout;
    throw this.failure(args, stderr || stdout);
  }

  failure(args: readonly string[], output: string): LamError {
    if (isEngineDown(output)) return notRunning(this.#options.platform);
    // Only the subcommand: other arguments may hold secrets.
    const command = args[0] === "compose" ? "docker compose" : `docker ${args[0]}`;
    return new LamError("LAM_E_RUNTIME_UNAVAILABLE", `${command} failed: ${lastLines(output)}`, {
      hint: "check the message from Docker above",
    });
  }
}

export function lastLines(output: string, count = 5): string {
  return output.trim().split(/\r?\n/).slice(-count).join("\n") || "no output";
}

export function isEngineDown(output: string): boolean {
  return /cannot connect to the docker daemon|is the docker daemon running|docker_engine|dockerDesktop\w*Engine|docker desktop is (starting|unable)|error during connect/i.test(
    output,
  );
}

const INSTALL_HINTS: Partial<Record<NodeJS.Platform, string>> = {
  win32: "install Docker Desktop from https://docs.docker.com/desktop/ and start it",
  darwin: "install Docker Desktop, OrbStack or Colima, for example: brew install --cask docker",
  linux: "install Docker Engine: https://docs.docker.com/engine/install/",
};
const START_HINTS: Partial<Record<NodeJS.Platform, string>> = {
  win32: "start Docker Desktop and wait until it is ready",
  darwin: "start Docker Desktop, or run: colima start",
  linux:
    "run: sudo systemctl start docker. If it runs already, your user may lack access to it (group docker)",
};

export function notInstalled(platform: NodeJS.Platform): LamError {
  return new LamError("LAM_E_RUNTIME_UNAVAILABLE", "Docker is not installed", {
    hint: INSTALL_HINTS[platform] ?? INSTALL_HINTS.linux!,
  });
}

export function notRunning(platform: NodeJS.Platform): LamError {
  return new LamError("LAM_E_RUNTIME_UNAVAILABLE", "Docker is installed but not running", {
    hint: START_HINTS[platform] ?? START_HINTS.linux!,
  });
}

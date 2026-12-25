import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Environment,
  type GatedRequest,
  LamError,
  type NpmClient,
  type NpmVersions,
} from "@lam/core";
import { execa } from "execa";

export interface NpmOptions {
  /** Folder whose .npmrc counts, besides that of the user. */
  cwd: string;
  env: Environment;
  signal?: AbortSignal | undefined;
}

const QUIET = ["--json", "--no-update-notifier", "--no-fund", "--no-audit", "--loglevel=error"];

/** Reads packages with the npm of the user, which knows their registries and how to sign in. */
export class NpmProgram implements NpmClient {
  readonly #options: NpmOptions;
  #config: Promise<Record<string, unknown>> | undefined;

  constructor(options: NpmOptions) {
    this.#options = options;
  }

  async registryOf(name: string): Promise<string | undefined> {
    this.#config ??= this.#npm(["config", "list", "--json"]).then(({ data }) =>
      typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {},
    );
    const config = await this.#config;
    const scope = name.startsWith("@") ? name.slice(0, name.indexOf("/")) : "";
    const registry = config[`${scope}:registry`] ?? config.registry;
    return typeof registry === "string" ? registry : undefined;
  }

  async view(name: string, { signal }: GatedRequest): Promise<NpmVersions | undefined> {
    const { data, code } = await this.#npm(["view", name, "versions", "dist-tags"], signal);
    if (code === "E404") return undefined;
    if (code !== undefined) throw failed(`look up the package ${name}`, data);
    const { versions = [], "dist-tags": tags } = data as {
      versions?: string | string[];
      "dist-tags"?: { latest?: string };
    };
    return {
      versions: typeof versions === "string" ? [versions] : versions,
      ...(tags?.latest === undefined ? {} : { latest: tags.latest }),
    };
  }

  async pack(name: string, version: string, { signal }: GatedRequest): Promise<Uint8Array> {
    const folder = await mkdtemp(join(tmpdir(), "lam-npm-"));
    try {
      const target = ["--pack-destination", folder, "--ignore-scripts"];
      const { data, code } = await this.#npm(["pack", `${name}@${version}`, ...target], signal);
      if (code !== undefined) throw failed(`download the package ${name}@${version}`, data);
      const file = (await readdir(folder)).find((item) => item.endsWith(".tgz"));
      if (file === undefined) throw failed(`download the package ${name}@${version}`, data);
      return await readFile(join(folder, file));
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  async search(scope: string, text: string, { signal }: GatedRequest) {
    const { data, code } = await this.#npm(["search", `${scope}/${text}`], signal);
    if (code !== undefined || !Array.isArray(data)) throw failed(`search ${scope}`, data);
    return (data as { name: string; version: string; description?: string }[]).map(
      ({ name, version, description }) => ({
        name,
        version,
        ...(description ? { description } : {}),
      }),
    );
  }

  /** Run npm. `code` is its error code, if any. */
  async #npm(
    args: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ data: unknown; code: string | undefined }> {
    const { cwd, env, signal: interrupted } = this.#options;
    const signals = [signal, interrupted].filter((item) => item !== undefined);
    const result = await execa("npm", [...args, ...QUIET], {
      cwd,
      env: env as Record<string, string>,
      extendEnv: false,
      stdin: "ignore",
      reject: false,
      maxBuffer: 64 * 1024 * 1024,
      ...(signals.length > 0 ? { cancelSignal: AbortSignal.any(signals) } : {}),
    });
    if (result.code === "ENOENT") {
      throw new LamError("LAM_E_COMMAND_FAILED", "npm is not installed", {
        hint: "assets from npm packages need the npm program",
      });
    }
    let data: unknown;
    try {
      data = JSON.parse(result.stdout);
    } catch {
      data = undefined;
    }
    if (result.exitCode === 0) return { data, code: undefined };
    const error = (data as { error?: { code?: string; summary?: string } } | undefined)?.error;
    const summary = error?.summary ?? result.stderr.split("\n").find((line) => line !== "");
    return { data: summary ?? "no reason given", code: error?.code ?? "UNKNOWN" };
  }
}

function failed(what: string, reason: unknown): LamError {
  const text = typeof reason === "string" ? reason : "npm gave an unexpected answer";
  return new LamError(
    "LAM_E_FETCH_FAILED",
    `cannot ${what}: ${text.replace(/(:\/\/)[^/@\s]*@/g, "$1***@")}`,
    { hint: "check your npm configuration, and that npm is signed in to the registry" },
  );
}

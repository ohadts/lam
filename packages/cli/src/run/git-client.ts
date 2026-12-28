import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  type Environment,
  type FileTree,
  type GatedRequest,
  type GitClient,
  LamError,
  digestBytes,
} from "@lam/core";
import { execa } from "execa";

/** Branches, tags and the default branch. Not the pull requests of a hosting service. */
const REFSPECS = [
  "+refs/heads/*:refs/heads/*",
  "+refs/tags/*:refs/tags/*",
  "+HEAD:refs/lam/default",
];
const MAX_FILE = 64 * 1024 * 1024;

/** Variables that tie git to the repository somebody works in, as inside of a hook. */
const REPOSITORY_VARIABLES =
  /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|NAMESPACE|PREFIX|.*OBJECT.*)$/;

export interface GitOptions {
  /** Folder for copies of repositories. */
  root: string;
  env: Environment;
  signal?: AbortSignal | undefined;
}

/** Reads assets with the git of the user, which knows how to sign in. */
export class GitProgram implements GitClient {
  readonly #options: GitOptions;
  readonly #files = new Map<string, Promise<ReadonlyMap<string, TreeEntry>>>();

  constructor(options: GitOptions) {
    this.#options = options;
  }

  /** The folder of a copy. The name is for people, the hash tells repositories apart. */
  #folder(url: string): string {
    const name = basename(url.replace(/\/+$/, ""), ".git")
      .replace(/[^\w.-]/g, "-")
      .slice(0, 40);
    const hash = digestBytes(Buffer.from(url)).slice("sha256:".length, "sha256:".length + 10);
    return join(this.#options.root, `${name}-${hash}.git`);
  }

  async sync(url: string, { signal, progress }: GatedRequest): Promise<void> {
    const folder = this.#folder(url);
    const fetchInto = async (dir: string): Promise<void> => {
      const args = ["fetch", "--force", "--prune", "--no-tags", "--no-write-fetch-head"];
      const result = await this.#git(dir, [...args, "--progress", "--", url, ...REFSPECS], {
        signal,
        progress,
      });
      if (result.code === 0) return;
      const reason = lastLine(result.stderr);
      throw new LamError("LAM_E_FETCH_FAILED", `cannot fetch ${url}: ${reason}`, {
        hint: "check the address, and that git can read it without asking for a password",
      });
    };
    if (await exists(folder)) {
      await fetchInto(folder);
      this.#files.clear();
      return;
    }
    // Another lamctl may do the same. The first complete copy stays.
    const temporary = `${folder}.${process.pid}.tmp`;
    await mkdir(temporary, { recursive: true });
    try {
      await this.#expect(temporary, ["init", "--quiet", "--bare"]);
      // Commits that a lock names must not disappear when their tag moves.
      await this.#expect(temporary, ["config", "gc.auto", "0"]);
      await fetchInto(temporary);
      try {
        await rename(temporary, folder);
      } catch (error) {
        if (!(await exists(folder))) throw error;
      }
    } finally {
      await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
    }
  }

  async refs(url: string): Promise<ReadonlyMap<string, string> | undefined> {
    const folder = this.#folder(url);
    if (!(await exists(folder))) return undefined;
    // For an annotated tag, the second hash is the commit it points to.
    const format = "--format=%(refname) %(objectname) %(*objectname)";
    const text = textOf(await this.#expect(folder, ["for-each-ref", format]));
    return new Map(
      text
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
          const [ref = "", object = "", commit = ""] = line.split(" ");
          return [ref === "refs/lam/default" ? "HEAD" : ref, commit || object];
        }),
    );
  }

  async commit(url: string, hash: string): Promise<string | undefined> {
    const folder = this.#folder(url);
    if (!/^[0-9a-f]{7,64}$/.test(hash) || !(await exists(folder))) return undefined;
    const args = ["rev-parse", "--verify", "--quiet", "--end-of-options", `${hash}^{commit}`];
    const { code, stdout } = await this.#git(folder, args);
    return code === 0 ? textOf(stdout).trim() : undefined;
  }

  tree(url: string, commit: string): FileTree {
    const folder = this.#folder(url);
    const files = (): Promise<ReadonlyMap<string, TreeEntry>> => {
      const key = `${folder} ${commit}`;
      const known = this.#files.get(key) ?? this.#list(folder, commit);
      this.#files.set(key, known);
      return known;
    };
    const locate = async (path: string): Promise<TreeEntry | undefined> => {
      const entry = (await files()).get(path);
      if (entry?.mode === "120000") {
        throw new LamError("LAM_E_PATH_ESCAPE", `${url}: ${path} is a link`, {
          hint: "assets have to contain the files they use",
        });
      }
      return entry;
    };
    return {
      kind: async (path) => {
        const entry = await locate(path);
        if (entry) return entry.type === "blob" ? "file" : undefined;
        const inside = [...(await files()).keys()].some((name) => name.startsWith(`${path}/`));
        return inside ? "directory" : undefined;
      },
      read: async (path) => {
        const entry = await locate(path);
        if (entry?.type !== "blob") {
          throw new LamError("LAM_E_FILE_UNREADABLE", `${url} has no file ${path}`);
        }
        return this.#expect(folder, ["cat-file", "blob", entry.object]);
      },
      list: async (path) => {
        const names = [...(await files()).keys()]
          .filter((name) => name.startsWith(`${path}/`))
          .map((name) => name.slice(path.length + 1).split("/")[0]!);
        return [...new Set(names)].sort();
      },
    };
  }

  async #list(folder: string, commit: string): Promise<ReadonlyMap<string, TreeEntry>> {
    const text = textOf(await this.#expect(folder, ["ls-tree", "-r", "-z", commit]));
    return new Map(
      text
        .split("\0")
        .filter((line) => line !== "")
        .map((line) => {
          const tab = line.indexOf("\t");
          const [mode = "", type = "", object = ""] = line.slice(0, tab).split(" ");
          return [line.slice(tab + 1), { mode, type, object }];
        }),
    );
  }

  async #expect(cwd: string, args: readonly string[]): Promise<Uint8Array> {
    const { code, stdout, stderr } = await this.#git(cwd, args);
    if (code === 0) return stdout;
    throw new LamError("LAM_E_FETCH_FAILED", `git ${args[0]} failed: ${lastLine(stderr)}`, {
      hint: `delete ${cwd} to start with a new copy`,
    });
  }

  async #git(
    cwd: string,
    args: readonly string[],
    { signal, progress }: Partial<GatedRequest> = {},
  ): Promise<{ code: number; stdout: Uint8Array; stderr: string }> {
    const { env, signal: interrupted } = this.#options;
    const signals = [signal, interrupted].filter((item) => item !== undefined);
    const own = Object.entries(env).filter(([name]) => !REPOSITORY_VARIABLES.test(name));
    // Hooks and file system monitors are programs that a configuration can name.
    const safe = [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "maintenance.auto=false",
    ];
    const child = execa("git", [...safe, ...args], {
      cwd,
      env: {
        ...Object.fromEntries(own),
        // There may be nobody who can answer.
        GIT_TERMINAL_PROMPT: "0",
        GIT_SSH_COMMAND: env.GIT_SSH_COMMAND ?? "ssh -oBatchMode=yes",
        LC_ALL: "C",
      },
      extendEnv: false,
      encoding: "buffer",
      maxBuffer: MAX_FILE,
      stdin: "ignore",
      reject: false,
      ...(signals.length > 0 ? { cancelSignal: AbortSignal.any(signals) } : {}),
    });
    if (progress)
      child.stderr.on("data", (data: Buffer) => /\d+%/.test(String(data)) && progress());
    const result = await child;
    if (result.code === "ENOENT") {
      throw new LamError("LAM_E_COMMAND_FAILED", "git is not installed", {
        hint: "assets from Git repositories need the git program",
      });
    }
    return {
      code: result.exitCode ?? 1,
      stdout: result.stdout,
      stderr: textOf(result.stderr),
    };
  }
}

const textOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

interface TreeEntry {
  mode: string;
  type: string;
  object: string;
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

/** What git says is wrong, without the progress before it and without credentials. */
function lastLine(text: string): string {
  const lines = text.split(/[\r\n]+/).filter((line) => line.trim() !== "");
  const fatal = lines.findLast((line) => /^(fatal|error|remote|ssh):/.test(line)) ?? lines.at(-1);
  return (fatal ?? "no reason given").replace(/(:\/\/)[^/@\s]*@/g, "$1***@");
}

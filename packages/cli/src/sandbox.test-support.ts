import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { FakeRuntime } from "@lam/testkit";
import { expect, onTestFinished } from "vitest";
import type { Services } from "./context.js";
import { main } from "./main.js";

/** A temporary folder with its own LAM_HOME, and `lamctl` run inside this process. */
export class Sandbox {
  readonly runtime = new FakeRuntime();

  /** Images whose digests were looked up. */
  get requests(): string[] {
    return this.runtime.calls.flatMap((call) => /^resolve (.*)/.exec(call)?.[1] ?? []);
  }

  env: Record<string, string> = {};
  services: Partial<Services> = {};

  private constructor(
    readonly root: string,
    readonly dir: string,
  ) {
    this.env = { LAM_HOME: join(root, "home") };
  }

  static async create(name = "My Shop"): Promise<Sandbox> {
    const root = await mkdtemp(join(tmpdir(), "lam-cli-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const sandbox = new Sandbox(root, join(root, name));
    await mkdir(sandbox.dir);
    return sandbox;
  }

  static async project(yaml?: string): Promise<Sandbox> {
    const sandbox = await Sandbox.create();
    await sandbox.ok("init");
    if (yaml !== undefined) await sandbox.write("lam.yaml", `lamVersion: 1\nname: shop\n${yaml}`);
    return sandbox;
  }

  async lam(args: string[], cwd = this.dir, signal?: AbortSignal) {
    let stdout = "";
    let stderr = "";
    const code = await main({
      args,
      cwd,
      env: this.env,
      platform: process.platform,
      arch: "x64",
      ...(signal ? { signal } : {}),
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: (text) => (stderr += text) },
      services: {
        runtime: ({ signal }) => {
          if (signal) this.runtime.signal = signal;
          else delete this.runtime.signal;
          return this.runtime;
        },
        tty: false,
        openUrl: () => Promise.resolve(true),
        reachable: () => Promise.resolve(true),
        freeSpace: () => Promise.resolve(100 * 1024 ** 3),
        probe: { isFree: () => Promise.resolve(true), excludedRanges: () => Promise.resolve([]) },
        ...this.services,
      },
    });
    return { code, stdout, stderr };
  }

  async ok(...args: string[]) {
    const result = await this.lam(args);
    expect(result, `lamctl ${args.join(" ")}\n${result.stderr}`).toMatchObject({ code: 0 });
    return result;
  }

  read(path: string): Promise<string> {
    return readFile(join(this.dir, path), "utf8");
  }

  async write(path: string, text: string): Promise<void> {
    await mkdir(dirname(join(this.dir, path)), { recursive: true });
    await writeFile(join(this.dir, path), text);
  }

  /** Every file below the sandbox with its content, LAM_HOME included. */
  async snapshot(): Promise<Record<string, string>> {
    const entries = await readdir(this.root, { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile());
    return Object.fromEntries(
      await Promise.all(
        files.map(async (file) => {
          const path = join(file.parentPath, file.name);
          return [relative(this.root, path), await readFile(path, "utf8")] as const;
        }),
      ),
    );
  }
}

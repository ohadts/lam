import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { LamError } from "@lam/core";
import { InfoOutputSchema, ListOutputSchema, fixtureDigests } from "@lam/testkit";
import { describe, expect, it, onTestFinished } from "vitest";
import { parse } from "yaml";
import type { Services } from "./context.js";
import { main } from "./main.js";

const CUSTOM = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: crm, version: 1.0.0 }
spec:
  parameters:
    token: { type: string, required: true, secret: true }
    size: { type: integer, default: 1 }
    tags: { type: array, items: { type: string }, default: [] }
  services:
    main:
      image: example/crm:1
      env: { TOKEN: "\${params.token}" }
      ports: [{ name: http, container: 80 }]
      readiness: { tcp: { port: http } }
  outputs: { url: "http://\${service.main.host}:\${service.main.ports.http}/\${params.token}" }
`;

/** A temporary folder with its own LAM_HOME, and `lam` run inside this process. */
class Sandbox {
  readonly requests: string[] = [];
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

  async lam(args: string[], cwd = this.dir) {
    let stdout = "";
    let stderr = "";
    const code = await main({
      args,
      cwd,
      env: this.env,
      platform: process.platform,
      arch: "x64",
      stdout: { write: (text) => (stdout += text) },
      stderr: { write: (text) => (stderr += text) },
      services: {
        images: {
          resolve: (ref) => {
            this.requests.push(ref);
            return Promise.resolve(fixtureDigests([ref])[ref]!);
          },
        },
        probe: { isFree: () => Promise.resolve(true), excludedRanges: () => Promise.resolve([]) },
        ...this.services,
      },
    });
    return { code, stdout, stderr };
  }

  async ok(...args: string[]) {
    const result = await this.lam(args);
    expect(result, `lam ${args.join(" ")}`).toMatchObject({ code: 0 });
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

describe("lam init", () => {
  it("AC-02.1: creates the project once, unless forced", async () => {
    const box = await Sandbox.create();
    await box.write(".gitignore", "node_modules\r\n/.lam\r\n");
    await box.ok("init");
    expect(await box.read("lam.yaml")).toMatch(/^lamVersion: 1\nname: my-shop\n/);
    expect(await readdir(join(box.dir, "lam"))).toEqual([]);
    expect(await box.read(".gitignore")).toBe("node_modules\r\n/.lam\r\n.env.lam\r\n");
    expect(await box.read(".gitattributes")).toBe("lam/** text eol=lf\n");

    const before = await box.snapshot();
    const second = await box.lam(["init"]);
    expect(second.code).toBe(7);
    expect(second.stderr).toContain("LAM_E_PROJECT_EXISTS");
    expect(await box.snapshot()).toEqual(before);
    await box.ok("init", "--force", "--name", "other");
    expect(await box.read("lam.yaml")).toContain("name: other\n");
    expect(await box.read(".gitignore")).toBe("node_modules\r\n/.lam\r\n.env.lam\r\n");
  });

  it("AC-02.1: ignores both paths in an empty folder, and rejects a bad name", async () => {
    const box = await Sandbox.create("123 — ☃");
    expect((await box.lam(["init", "--name", "No Spaces"])).code).toBe(3);
    expect(await box.snapshot()).toEqual({});
    await box.ok("init");
    expect(await box.read(".gitignore")).toBe(".lam/\n.env.lam\n");
    expect((await box.ok("list")).stdout).toContain("No assets yet");
  });
});

describe("lam install", () => {
  it("AC-02.2: adds the instance, keeps comments and pins the manifest", async () => {
    const box = await Sandbox.project("# our database\nassets: {}\n");
    await box.ok(
      "install",
      "postgres@16",
      "--as",
      "db",
      "--with",
      "user=app",
      "--port",
      "postgres=6000",
    );
    const yaml = await box.read("lam.yaml");
    expect(yaml).toContain("# our database");
    expect(yaml).toMatch(/use: postgres@16/);
    const lock = parse(await box.read("lam.lock")) as {
      assets: Record<string, { ref: string; manifest: { digest: string } }>;
    };
    expect(lock.assets.db).toMatchObject({
      ref: "postgres@16",
      manifest: {
        name: "postgres",
        digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as string,
      },
    });
    const { instances } = JSON.parse((await box.ok("list", "--json")).stdout) as {
      instances: unknown[];
    };
    expect(instances).toMatchObject([{ name: "db", version: "16", ports: [{ host: 6000 }] }]);
  });

  it("AC-02.3: a second instance needs its own name", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "postgres");
    const before = await box.snapshot();
    const second = await box.lam(["install", "postgres"]);
    expect(second.stderr).toContain("LAM_E_INSTANCE_EXISTS");
    expect(second.stderr).toMatch(/hint:.*--as/);
    expect(await box.snapshot()).toEqual(before);
    // The variables collide until the user adds a prefix, which needs the instance to exist.
    const third = await box.ok("install", "postgres", "--as", "db2");
    expect(third.stderr).toContain("both produce");
    expect(third.stderr).toContain("DB2_");
  });

  it("AC-02.4: installs a custom manifest, or lists everything wrong with it", async () => {
    const box = await Sandbox.project();
    await box.write("lam/assets/crm.lam.yaml", CUSTOM);
    const sub = join(box.dir, "lam");
    const args = [
      "install",
      "./assets/crm.lam.yaml",
      "--with",
      "token=hunter2",
      "size=3",
      "tags=a,b",
    ];
    const installed = await box.lam(args, sub);
    expect(installed).toMatchObject({ code: 0 });
    expect(installed.stdout + installed.stderr).not.toContain("hunter2");
    expect(await box.read("lam.yaml")).toContain("./lam/assets/crm.lam.yaml");
    expect((await box.ok("info", "crm")).stdout).toMatch(/size +integer +3/);

    const broken = CUSTOM.replace("1.0.0", "one").replace("container: 80", "container: 0");
    await box.write("bad.lam.yaml", broken);
    const before = await box.snapshot();
    const failed = await box.lam(["install", "./bad.lam.yaml", "--as", "bad"]);
    expect(failed.code).toBe(3);
    expect(failed.stderr).toMatch(/bad\.lam\.yaml:3:/);
    expect(failed.stderr).toMatch(/bad\.lam\.yaml:13:/);
    expect(await box.snapshot()).toEqual(before);
  });

  it("rejects wrong parameters and flags without changing anything or repeating values", async () => {
    const box = await Sandbox.project();
    const before = await box.snapshot();
    for (const [args, code, text] of [
      [["postgres", "--with", "usr=app"], 3, "did you mean `user`?"],
      [["postgres", "--with", "version=9"], 3, "LAM_E_PARAM_INVALID"],
      [["postgres", "--with", "hunter2"], 2, "name=value"],
      [["postgres", "--port", "postgres=x"], 2, "not a port number"],
      [["postgres", "--port", "sql=6000"], 3, "sql"],
      [["postgres", "redis", "--as", "x"], 2, "exactly one"],
      [["postgers"], 3, "did you mean `postgres`?"],
    ] as const) {
      const result = await box.lam(["install", ...args]);
      expect(result.stderr).toContain(text);
      expect(result.stderr).not.toContain("hunter2");
      expect(result.code).toBe(code);
    }
    expect(await box.snapshot()).toEqual(before);
  });

  it("AC-02.13: running it again changes nothing", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "postgres", "redis");
    const before = await box.snapshot();
    expect((await box.ok("install")).stdout).toContain("up to date");
    expect(await box.snapshot()).toEqual(before);
  });

  it("AC-02.16: --frozen-lockfile accepts an exact lock and otherwise changes nothing", async () => {
    const box = await Sandbox.project();
    const frozen = async () => {
      const before = await box.snapshot();
      box.requests.length = 0;
      const result = await box.lam(["install", "--frozen-lockfile"]);
      expect(box.requests).toEqual([]);
      expect(await box.snapshot()).toEqual(before);
      return result;
    };
    await box.write("crm.lam.yaml", CUSTOM);
    await box.write("lam.yaml", "lamVersion: 1\nname: shop\nassets: { db: { use: postgres } }\n");
    expect((await frozen()).stderr).toContain("LAM_E_LOCK_MISMATCH");
    await box.ok("install", "./crm.lam.yaml", "--with", "token=t");
    expect((await frozen()).code).toBe(0);

    await box.write("crm.lam.yaml", CUSTOM.replace("default: 1", "default: 2"));
    expect(await frozen()).toMatchObject({
      code: 3,
      stderr: expect.stringContaining("has changed") as string,
    });
    for (const extra of [["redis"], ["--as", "x"], ["--with", "a=b"], ["--port", "a=1"]]) {
      expect((await box.lam(["install", "--frozen-lockfile", ...extra])).code).toBe(2);
    }
    await box.write("crm.lam.yaml", CUSTOM);
    await box.write("lam.lock", "{");
    expect((await frozen()).code).toBe(3);
  });

  it("AC-02.17: works offline once installed, and names what is missing otherwise", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "postgres");
    box.requests.length = 0;
    await box.ok("--offline", "install");
    box.env.LAM_OFFLINE = "1";
    await box.ok("install");
    const other = await box.lam(["install", "redis"]);
    expect(other.code).toBe(6);
    expect(other.stderr).toContain("LAM_E_OFFLINE_REQUIRED");
    expect(box.requests).toEqual([]);
  });

  it("never makes up digests when there is no runtime to ask", async () => {
    const box = await Sandbox.project();
    const { imageSource } = await import("./images.js");
    box.services = { images: imageSource({}) };
    const before = await box.snapshot();
    const result = await box.lam(["install", "postgres"]);
    expect(result.code).toBe(4);
    expect(result.stderr).toContain("LAM_E_RUNTIME_UNAVAILABLE");
    expect(await box.snapshot()).toEqual(before);
    await expect(imageSource({ LAM_RUNTIME: "fake" }).resolve("a:1")).rejects.toThrow(LamError);
  });
});

describe("lam uninstall", () => {
  it("removes the instance and its pins only", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "redis");
    const [yaml, lock] = [await box.read("lam.yaml"), await box.read("lam.lock")];
    await box.ok("install", "postgres");
    await box.ok("uninstall", "postgres");
    expect(await box.read("lam.yaml")).toBe(yaml);
    expect(await box.read("lam.lock")).toBe(lock);
  });

  it("refuses while lam.yaml still uses it, or when it does not exist", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "redis");
    await box.write(
      "lam.yaml",
      `lamVersion: 1
name: shop
assets: { redis: { use: redis } }
env: { vars: { CACHE: "\${assets.redis.outputs.url}" } }
`,
    );
    const before = await box.snapshot();
    const used = await box.lam(["uninstall", "redis"]);
    expect(used.stderr).toContain("env.vars.CACHE");
    expect(used.code).not.toBe(0);
    expect((await box.lam(["uninstall", "nope"])).code).not.toBe(0);
    expect(await box.snapshot()).toEqual(before);
  });
});

describe("reading commands", () => {
  it("AC-02.9: list and info print documents that match their schemas", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "postgres", "--as", "db", "--with", "password=hunter2");
    const json = async (...args: string[]): Promise<unknown> =>
      JSON.parse((await box.ok(...args, "--json")).stdout);
    const list = ListOutputSchema.parse(await json("list"));
    expect(list.instances[0]).toMatchObject({ name: "db", source: "builtin", state: "stopped" });

    const instance = InfoOutputSchema.parse(await json("info", "db"));
    const password = (info: typeof instance) =>
      info.parameters.find(({ name }) => name === "password");
    expect(password(instance)).toMatchObject({ default: "••••", value: "••••" });
    expect(JSON.stringify(instance)).not.toContain("hunter2");
    expect(instance.outputs.filter(({ secret }) => secret).map(({ name }) => name)).toEqual([
      "password",
      "url",
    ]);
    const asset = InfoOutputSchema.parse(await json("info", "postgres"));
    expect(asset.instance).toBeNull();
    expect(password(asset)).toMatchObject({ default: "••••" });
    const shown = InfoOutputSchema.parse(await json("info", "db", "--show-secrets"));
    expect(password(shown)).toMatchObject({ value: "hunter2" });
    expect((await box.ok("info", "db")).stdout).not.toContain("hunter2");
  });

  it("AC-02.9: info describes an asset with required parameters", async () => {
    const box = await Sandbox.create();
    await box.write("crm.lam.yaml", CUSTOM);
    expect((await box.ok("info", "./crm.lam.yaml")).stdout).toContain("(required)");
    // Also with -C, without a project.
    const elsewhere = await box.lam(["-C", box.dir, "info", "./crm.lam.yaml"], box.root);
    expect(elsewhere).toMatchObject({ code: 0 });
  });

  it("search finds built-in assets by name, tag and description", async () => {
    const box = await Sandbox.create();
    expect((await box.ok("search", "cache")).stdout).toContain("redis");
    expect((await box.ok("search", "nothing-like-this")).stdout).toContain("No asset matches");
    const all = JSON.parse((await box.ok("search", "--json")).stdout) as { assets: unknown[] };
    expect(all.assets).toHaveLength(2);
  });

  it("AC-02.19, AC-02.21: plan shows no secrets and changes no bytes", async () => {
    const box = await Sandbox.project();
    await box.ok("install", "postgres", "--with", "password=hunt&r2");
    await box.write(".lam/state.json", "{ damaged");
    const before = await box.snapshot();
    const { stdout } = await box.ok("plan", "--json");
    await box.ok("list");
    await box.ok("info", "postgres");
    expect(await box.snapshot()).toEqual(before);
    expect(stdout).not.toMatch(/hunt(&|%26)r2/);
    expect(JSON.parse(stdout)).toMatchObject({
      changes: { services: [{ service: "postgres/main", action: "create" }] },
    });
    const repaired = await box.ok("install");
    expect(repaired.stderr).toContain("state.json.bak-");
  });

  it("AC-02.18: plan selects a profile", async () => {
    const box = await Sandbox.project(
      "assets: { a: { use: postgres }, b: { use: redis } }\nprofiles: { cache: [b] }\n",
    );
    await box.ok("install");
    const { stdout } = await box.ok("--profile", "cache", "plan");
    expect(stdout).toContain("b/main");
    expect(stdout).not.toContain("a/main");
    expect((await box.lam(["--profile", "nope", "plan"])).code).toBe(2);
  });
});

describe("command line", () => {
  it("AC-02.10: a mutating command waits for nobody: a held lock exits 7", async () => {
    const box = await Sandbox.project();
    await box.write(".lam/lock.pid", `${process.ppid}\n`);
    for (const args of [
      ["install", "redis"],
      ["uninstall", "redis"],
    ]) {
      const result = await box.lam(args);
      expect(result.code).toBe(7);
      expect(result.stderr).toContain("LAM_E_LOCKED");
    }
    await box.ok("list");
  });

  it("AC-02.11: every command finds the project from a subfolder and with -C", async () => {
    const box = await Sandbox.project();
    const deep = join(box.dir, "src", "deep");
    await mkdir(deep, { recursive: true });
    const commands = [
      ["install", "redis"],
      ["install", "--frozen-lockfile"],
      ["list"],
      ["info", "redis"],
      ["plan"],
      ["uninstall", "redis"],
    ];
    for (const args of commands) {
      expect(await box.lam(args, deep), args.join(" ")).toMatchObject({ code: 0 });
    }
    for (const args of commands) {
      const result = await box.lam(["-C", relative(box.root, deep), ...args], box.root);
      expect(result, args.join(" ")).toMatchObject({ code: 0 });
    }
    const outside = await box.lam(["list"], box.root);
    expect(outside.stderr).toContain("LAM_E_PROJECT_NOT_FOUND");
    expect((await box.lam(["-C", "nowhere", "list"])).code).toBe(2);
  });

  it("reports usage errors with exit code 2, as JSON when asked", async () => {
    const box = await Sandbox.create();
    for (const args of [["nope"], ["list", "--nope"], ["uninstall"], ["--cwd"]]) {
      const { code, stderr, stdout } = await box.lam(args);
      expect([code, stdout]).toEqual([2, ""]);
      expect(stderr).toContain("LAM_E_USAGE");
    }
    const json = await box.lam(["--json", "list"]);
    expect(json.stderr).toBe("");
    expect(JSON.parse(json.stdout)).toEqual({
      error: {
        code: "LAM_E_PROJECT_NOT_FOUND",
        message: expect.any(String) as string,
        hint: expect.any(String) as string,
      },
    });
  });

  it("prints help and versions", async () => {
    const box = await Sandbox.create();
    expect((await box.ok()).stdout).toContain("Usage: lam");
    const help = (await box.ok("help", "install")).stdout;
    expect(help).toContain("--frozen-lockfile");
    expect((await box.ok("--help")).stdout).not.toContain("plan ");
    expect((await box.ok("version")).stdout).toMatch(/core +\d/);
    expect((await box.ok("--version")).stdout).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("--debug writes a log without argument values, and keeps the last ten", async () => {
    const box = await Sandbox.project();
    for (let index = 0; index < 12; index++) {
      await box.write(`.lam/logs/lam-2020-01-01T00-00-${10 + index}-000Z.log`, "");
    }
    const result = await box.lam(["--debug", "install", "nope", "--with", "password=hunter2"]);
    expect(result.stderr).toMatch(/\n +at /);
    const logs = (await readdir(join(box.dir, ".lam/logs"))).sort();
    expect(logs).toHaveLength(10);
    const log = await box.read(`.lam/logs/${logs.at(-1)!}`);
    expect(log).toContain("LAM_E_ASSET_NOT_FOUND");
    expect(log).not.toContain("hunter2");
  });

  it("--quiet prints results and problems only", async () => {
    const box = await Sandbox.project();
    expect(await box.lam(["-q", "install", "redis"])).toEqual({ code: 0, stdout: "", stderr: "" });
    expect((await box.ok("-q", "list")).stdout).toContain("redis");
  });
});

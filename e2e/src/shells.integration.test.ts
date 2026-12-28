import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatusOutputSchema, describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { afterAll, beforeAll, expect, inject, it } from "vitest";

const windows = process.platform === "win32";

/** How each shell of this system runs a line, with the folder of the installed `lamctl` in its PATH. */
const SHELLS: Record<string, (line: string) => [string, string[]]> = windows
  ? {
      PowerShell: (line) => [
        "powershell.exe",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `${line}; exit $LASTEXITCODE`],
      ],
      cmd: (line) => ["cmd.exe", ["/d", "/s", "/c", `"${line}"`]],
    }
  : { sh: (line) => ["sh", ["-c", line]] };

/** The installed package on this computer itself, in a folder with a space and other letters. */
describeDocker("the installed CLI in the shells of this system", () => {
  let root: string;
  let bin: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "lam-shells-"));
    const prefix = join(root, "npm global");
    await mkdir(prefix);
    await execa("npm", [
      ...["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund"],
      inject("lamPackage"),
    ]);
    bin = windows ? prefix : join(prefix, "bin");
  });
  afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));

  it.each(Object.keys(SHELLS))("AC-12.13: %s starts, uses and removes a project", async (shell) => {
    const dir = join(root, `${shell} jürgen 空`);
    await mkdir(dir);
    const id = randomBytes(4).toString("hex");
    const key = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH")!;
    const env = {
      [key]: `${bin}${windows ? ";" : ":"}${process.env[key]}`,
      LAM_HOME: join(root, "home ü"),
    };
    const run = async (line: string) => {
      const [program, args] = SHELLS[shell]!(line);
      const result = await execa(program, args, {
        cwd: dir,
        env,
        reject: false,
        windowsVerbatimArguments: shell === "cmd",
      });
      expect(result.exitCode, `${line}\n${result.stdout}\n${result.stderr}`).toBe(0);
      return result.stdout;
    };

    const first = 22_000 + Object.keys(SHELLS).indexOf(shell) * 100;
    const lines = [
      ...["lamVersion: 1", `name: lam-test-${id}`],
      ...["assets:", "  cache:", "    use: redis@7", `    ports: { redis: ${first} }`],
      ...["env:", "  outputs:", "    - { format: dotenv, path: .env.lam }"],
      ...["settings:", `  portRange: [${first + 1}, ${first + 99}]`, ""],
    ];
    await writeFile(join(dir, "lam.yaml"), lines.join("\r\n"));
    try {
      await run("lamctl install");
      await run("lamctl up");
      expect(await readFile(join(dir, "lam.yaml"), "utf8")).toBe(lines.join("\r\n"));
      const { services } = StatusOutputSchema.parse(JSON.parse(await run("lamctl status --json")));
      expect(services).toMatchObject([{ service: "cache/main", health: "healthy" }]);
      // PowerShell loses the separator in the script npm made (ADR-172).
      expect(await run("lamctl exec cache -- redis-cli ECHO hello")).toBe("hello");
      await writeFile(join(dir, "show it.js"), "console.log(process.env.REDIS_URL)\r\n");
      expect(await run('lamctl run -- node "show it.js"')).toMatch(/^redis:\/\/.*127\.0\.0\.1:\d+/);
      // A program that is a script itself on Windows, and a folder given as a full path.
      expect(await run("lamctl run -- npm --version")).toMatch(/^\d+\.\d+\.\d+$/);
      await run("lamctl snapshot cache one");
      await run("lamctl restore cache one -y");
      expect(await run(`lamctl -C "${dir}" list`)).toContain("redis@7");
    } finally {
      await run("lamctl down --volumes -y");
    }
  });
});

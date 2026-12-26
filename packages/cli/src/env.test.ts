import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { GENERATED_HEADER, LamError } from "@lam/core";
import { StatusOutputSchema } from "@lam/testkit";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { runChild } from "./run/child.js";
import { git as gitIn } from "./run/git.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

const SECRET = "s3cret/pass";
const ENCODED = "s3cret%2Fpass";

/** Like a database: a secret, and other variables for Spring than for the rest. */
const DB = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: base, version: 1.0.0 }
spec:
  parameters:
    password: { type: string, default: ${SECRET}, secret: true }
  services:
    main:
      image: example/base:1
      volumes: [{ name: data, path: /data }]
      ports: [{ name: sql, container: 5432, preferredHost: 5432 }]
      readiness: { exec: [ready], interval: 10ms, timeout: 1s, retries: 3 }
  outputs:
    port: "\${service.main.ports.sql}"
    password: { value: "\${params.password}", secret: true }
    url: "sql://me:\${params.password | urlencode}@\${service.main.host}:\${outputs.port}/x"
  env:
    common: { DATABASE_URL: "\${outputs.url}", DB_PORT: "\${outputs.port}" }
    spring: { spring.datasource.url: "\${outputs.url}" }
`;
const CACHE = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: cache, version: 1.0.0 }
spec:
  services:
    main:
      image: example/cache:1
      ports: [{ name: tcp, container: 6379, preferredHost: 6379 }]
      readiness: { exec: [ready], interval: 10ms, timeout: 1s, retries: 3 }
  outputs: { port: "\${service.main.ports.tcp}" }
  env:
    common: { CACHE_PORT: "\${outputs.port}" }
    spring: { spring.cache.port: "\${outputs.port}" }
`;
const ASSETS = `assets:
  db: { use: ./base.lam.yaml }
  cache: { use: ./cache.lam.yaml }
`;
const YML = "src/main/resources/application-lam.yml";
const OUTPUTS = `  outputs:
    - { format: dotenv, path: .env.lam }
    - { format: spring-yaml, path: ${YML} }
`;

async function project(yaml = `${ASSETS}env:\n${OUTPUTS}`): Promise<Sandbox> {
  const box = await Sandbox.project(yaml);
  await box.write("base.lam.yaml", DB);
  await box.write("cache.lam.yaml", CACHE);
  return box;
}

const setYaml = (box: Sandbox, yaml: string) =>
  box.write("lam.yaml", `lamVersion: 1\nname: shop\n${yaml}`);
const git = (box: Sandbox, ...args: string[]) => gitIn(box.dir, ...args);
const ids = (box: Sandbox) =>
  Object.fromEntries(
    [...box.runtime.containers.values()].map((item) => [item.key, item.containerId]),
  );
const envOf = async (box: Sandbox, ...flags: string[]) => {
  const { stdout } = await box.ok("env", "--json", ...flags);
  return (JSON.parse(stdout) as { variables: Record<string, unknown> }).variables;
};

/** Let `lamctl run` start real programs. Returns what they are given and what they print. */
function realChildren(box: Sandbox) {
  const seen: { env: Record<string, string>; cwd: string }[] = [];
  box.env = { ...(process.env as Record<string, string>), ...box.env };
  box.services.runChild = (child) => {
    seen.push(child);
    return runChild({
      ...child,
      platform: process.platform,
      interactive: false,
      intercept: () => () => undefined,
      stdio: "ignore",
    });
  };
  return seen;
}

describe("env files", () => {
  it("AC-04.9: up writes every output and lists it", async () => {
    const box = await project();
    const { stdout } = await box.ok("up");
    expect(stdout).toContain("wrote .env.lam");
    expect(stdout).toContain(`Variables: .env.lam, ${YML}`);
    expect(await box.read(".env.lam")).toBe(
      `${GENERATED_HEADER}\nDATABASE_URL=sql://me:${ENCODED}@127.0.0.1:5432/x\nDB_PORT=5432\nCACHE_PORT=6379\n`,
    );
    expect(parse(await box.read(YML))).toEqual({
      spring: {
        datasource: { url: `sql://me:${ENCODED}@127.0.0.1:5432/x` },
        cache: { port: 6379 },
      },
    });
    const again = StatusOutputSchema.parse(JSON.parse((await box.ok("up", "--json")).stdout));
    expect(again.envFiles).toEqual([
      { path: ".env.lam", format: "dotenv", action: "unchanged" },
      { path: YML, format: "spring-yaml", action: "unchanged" },
    ]);
    if (process.platform !== "win32") {
      expect((await stat(join(box.dir, ".env.lam"))).mode & 0o777).toBe(0o600);
    }
  });

  it("AC-04.11: repairs missing files, ignores them in Git and spares files of the user", async () => {
    const box = await project();
    git(box, "init", "-q");
    await box.ok("up");
    const before = ids(box);
    expect(git(box, "status", "--porcelain", "-uall")).not.toMatch(/\.env\.lam|application-lam/);
    const ignored = await box.read(".gitignore");
    expect(ignored).toContain(`/${YML}\n`);

    const original = await box.read(".env.lam");
    await rm(join(box.dir, ".env.lam"));
    await rm(join(box.dir, YML));
    expect((await box.ok("diff")).stdout).toMatch(
      /\.env\.lam: create\n.*application-lam.yml: create/,
    );
    await box.ok("up");
    expect(await box.read(".env.lam")).toBe(original);
    expect(await box.read(YML)).toContain("datasource");
    expect(ids(box)).toEqual(before);
    expect(await box.read(".gitignore")).toBe(ignored);

    // Tracked, although it looks like a file of lamctl.
    git(box, "add", "-f", ".env.lam");
    await box.write(".env.lam", `${GENERATED_HEADER}\nOLD=1\n`);
    const calls = box.runtime.calls.length;
    const tracked = await box.lam(["up", "--recreate"]);
    expect(tracked).toMatchObject({ code: 2 });
    expect(tracked.stderr).toContain("git rm --cached .env.lam");
    expect(box.runtime.calls.slice(calls).join()).not.toMatch(/stop|create|remove/);
    expect((await box.lam(["up", "--dry-run"])).code).toBe(2);
    expect(await box.read(".env.lam")).toContain("OLD=1");
    git(box, "rm", "-q", "--cached", "-f", ".env.lam");
    await box.ok("up");
    expect(await box.read(".env.lam")).toBe(original);

    await box.write(YML, "server: { port: 1 }\n");
    const refused = await box.lam(["env", "--write"]);
    expect(refused).toMatchObject({ code: 2 });
    expect(refused.stderr).toContain("was not written by lamctl");
    box.services.ask = () => Promise.resolve("n");
    expect((await box.lam(["up"])).code).toBe(2);
    expect(await box.read(YML)).toBe("server: { port: 1 }\n");
    let questions = 0;
    box.services.ask = () => Promise.resolve((questions++, "y"));
    await box.ok("restart");
    expect(questions).toBe(1);
    expect(await box.read(YML)).toContain("datasource");
  });

  it("never writes over the files of the project itself", async () => {
    for (const path of ["lam.yaml", "./LAM.lock", ".lam/env", ".gitignore"]) {
      const box = await project(`env: { outputs: [{ format: json, path: ${path} }] }\n`);
      expect((await box.lam(["up"])).stderr).toContain("LAM_E_NAME_RESERVED");
    }
  });

  it("AC-04.14: install and uninstall refresh the files, cancelled commands do not", async () => {
    const box = await project(`assets:\n  db: { use: ./base.lam.yaml }\nenv:\n${OUTPUTS}`);
    await box.ok("up");
    expect(await box.read(".env.lam")).not.toContain("CACHE_PORT");
    await box.ok("install", "./cache.lam.yaml", "--as", "cache");
    expect(await box.read(".env.lam")).toMatch(/DB_PORT=5432\nCACHE_PORT=6379/);
    expect(await box.read(YML)).toMatch(/datasource[^]*cache/);

    const complete = await box.read(".env.lam");
    box.services.ask = () => Promise.resolve("n");
    await box.lam(["uninstall", "cache", "--purge"]);
    // The cache has no data, so nothing was asked. Data of db is.
    expect(await box.read(".env.lam")).not.toContain("CACHE_PORT");
    await box.lam(["uninstall", "db", "--purge"]);
    expect(await box.read(".env.lam")).toContain("DB_PORT=5432");
    expect(complete).toContain("DB_PORT=5432");

    const before = await box.read(".env.lam");
    await setYaml(box, `${ASSETS}env:\n${OUTPUTS}`);
    const cancel = new AbortController();
    box.runtime.onStart = () => cancel.abort();
    expect((await box.lam(["up"], box.dir, cancel.signal)).code).toBe(130);
    expect(await box.read(".env.lam")).toBe(before);
    box.runtime.onStart = () => undefined;
    await box.ok("up");
    expect(await box.read(".env.lam")).toContain("CACHE_PORT");

    await box.ok("uninstall", "db");
    expect(await box.read(".env.lam")).toBe(`${GENERATED_HEADER}\nCACHE_PORT=6379\n`);
    expect(await box.read(YML)).not.toContain("datasource");
    await rm(join(box.dir, YML));
    await box.ok("uninstall", "cache");
    expect(await box.read(".env.lam")).toBe(`${GENERATED_HEADER}\n`);
    await expect(box.read(YML)).rejects.toThrow("ENOENT");
  });

  it("AC-04.15: scoped commands keep the variables of running instances", async () => {
    const more = `  other: { use: ./cache.lam.yaml }\nenv:\n  prefix: { other: OTHER_ }\n${OUTPUTS}profiles: { minimal: [cache, other] }\n`;
    const box = await project(ASSETS + more);
    await box.ok("up", "db", "cache");
    const complete = await box.read(".env.lam");
    const spring = await box.read(YML);
    const db = ids(box)["db/main"];
    for (const command of ["up", "restart"]) {
      await box.ok(command, "cache");
      expect(await box.read(".env.lam")).toBe(complete);
      expect(await box.read(YML)).toBe(spring);
      expect(complete).toMatch(/DB_PORT=5432\nCACHE_PORT=6379/);
      expect(Object.keys(ids(box)).sort()).toEqual(["cache/main", "db/main"]);
      expect(ids(box)["db/main"]).toBe(db);
    }
    await box.ok("up", "cache", "--profile", "minimal");
    expect(await box.read(".env.lam")).toBe(`${GENERATED_HEADER}\nCACHE_PORT=6379\n`);
    expect(await box.read(YML)).not.toContain("datasource");

    await box.ok("down", "db");
    await box.ok("up", "cache");
    expect(await box.read(".env.lam")).not.toContain("DB_PORT");
    expect(Object.keys(ids(box))).toEqual(["cache/main"]);
  });
});

describe("lamctl env", () => {
  it("AC-04.7, AC-04.8: prints real values with the ports in use", async () => {
    const vars = '  vars: { MY_DB: "port=${assets.db.outputs.port}" }\n';
    const box = await project(`${ASSETS}env:\n${vars}`);
    // The usual port is taken.
    box.services.probe = {
      isFree: (port) => Promise.resolve(port !== 5432),
      excludedRanges: () => Promise.resolve([]),
    };
    const early = await box.lam(["env"]);
    expect(early.stderr).toContain("lamctl install");
    await box.ok("up");
    const { stdout, stderr } = await box.ok("env");
    expect(stdout).toContain(`DATABASE_URL=sql://me:${ENCODED}@127.0.0.1:20000/x`);
    expect(stdout).toContain("MY_DB=port=20000");
    expect(stderr).toBe("");
    expect(await envOf(box, "--format", "spring-yaml")).toHaveProperty(["spring.datasource.url"]);
    expect((await box.ok("env", "--shell", "fish")).stdout).toContain("set -gx DB_PORT '20000'");
    box.env.SHELL = "/bin/zsh";
    expect((await box.ok("env", "--format", "shell")).stdout).toContain("export DB_PORT='20000'");

    // From the state while nothing runs, and without Docker.
    await box.ok("down");
    const stopped = await box.ok("env");
    expect(stopped.stdout).toBe(stdout);
    expect(stopped.stderr).toContain("db is not running");
    box.runtime.unavailable = new LamError("LAM_E_RUNTIME_UNAVAILABLE", "no Docker");
    expect((await box.ok("env")).stdout).toBe(stdout);
  });

  it("checks its options", async () => {
    const box = await project();
    for (const args of [
      ["--format", "xml"],
      ["--shell", "cmd"],
      ["--shell", "bash", "--format", "json"],
      ["--write", "--format", "json"],
    ]) {
      expect((await box.lam(["env", ...args])).code).toBe(2);
    }
  });

  it("AC-04.10: applies prefixes, include, format defaults and overrides", async () => {
    const box = await project(`assets:
  db: { use: ./base.lam.yaml }
  db2: { use: ./base.lam.yaml }
  cache: { use: ./cache.lam.yaml }
env:
  include: [db, db2]
  prefix: { db2: SECOND_ }
  vars: { db_port: "mine", FROM_CACHE: "\${assets.cache.outputs.port}" }
`);
    await box.ok("up");
    expect(Object.keys(await envOf(box)).sort()).toEqual([
      "DATABASE_URL",
      "FROM_CACHE",
      "SECOND_DATABASE_URL",
      "SECOND_DB_PORT",
      "db_port",
    ]);
    expect(Object.keys(await envOf(box, "--format", "spring-properties"))).toContain(
      "SECOND_spring.datasource.url",
    );
    const clash = (await box.read("lam.yaml")).replace("SECOND_ ", '"" ');
    await box.write("lam.yaml", clash.replace(/ {2}prefix.*\n/, ""));
    const collision = await box.lam(["env"]);
    expect(collision).toMatchObject({ code: 3 });
    expect(collision.stderr).toContain("both produce DATABASE_URL, DB_PORT");
    expect(collision.stderr).not.toContain("s3cret");
  });
});

describe("secrets", () => {
  it("AC-04.8, AC-04.13: hides what is derived from a secret, except where it is needed", async () => {
    const box = await project();
    const seen = realChildren(box);
    await box.ok("up");
    const hidden = [
      await box.ok("outputs", "db"),
      await box.ok("outputs", "db", "url"),
      await box.ok("outputs", "db", "--json"),
      await box.ok("plan", "--json"),
      await box.ok("diff", "--json"),
      await box.ok("up", "--json", "--recreate"),
      await box.ok("env", "--write"),
      await box.ok("run", "--debug", "--", "node", "-e", "0"),
    ];
    box.runtime.onExec = () => ({ exitCode: 1, output: `no login for sql://me:${ENCODED}@x` });
    hidden.push(await box.lam(["up", "--recreate", "--debug", "--wait-timeout", "50ms"]));
    expect(hidden.at(-1)!.code).not.toBe(0);
    for (const { stdout, stderr } of hidden) expect(stdout + stderr).not.toContain("s3cret");
    const logs = Object.entries(await box.snapshot()).filter(([path]) => path.endsWith(".log"));
    expect(logs.length).toBeGreaterThan(0);
    for (const [, text] of logs) expect(text).not.toContain("s3cret");

    expect(hidden[0]!.stdout).toMatch(/password +••••/);
    expect(hidden[1]!.stdout).toBe("••••\n");
    expect(hidden[0]!.stderr).toContain("--show-secrets");
    const shown = await box.ok("outputs", "db", "password", "--show-secrets");
    expect(shown.stdout).toBe(`${SECRET}\n`);
    expect(seen[0]!.env.DATABASE_URL).toContain(ENCODED);
    expect(await box.read(".env.lam")).toContain(ENCODED);
  });

  it("outputs has two views and explains what is missing", async () => {
    const box = await project();
    await box.ok("install");
    expect((await box.lam(["outputs", "db"])).stderr).toContain("has not been started yet");
    await box.ok("up", "db");
    expect((await box.ok("outputs", "db", "port")).stdout).toBe("5432\n");
    const internal = await box.ok("outputs", "db", "url", "--internal", "--show-secrets");
    expect(internal.stdout).toBe(`sql://me:${ENCODED}@db-main:5432/x\n`);
    expect((await box.lam(["outputs", "db", "prt"])).stderr).toContain("port");
    expect((await box.lam(["outputs", "nope"])).code).toBe(2);
  });
});

describe("lamctl run", () => {
  it("AC-04.4: starts the project and returns the exit code of the command", async () => {
    const box = await project();
    const seen = realChildren(box);
    const { code, stdout } = await box.lam(["run", "--", "node", "-e", "process.exit(7)"]);
    expect({ code, stdout }).toEqual({ code: 7, stdout: "" });
    expect(Object.keys(ids(box))).toHaveLength(2);
    expect(seen[0]).toMatchObject({ cwd: box.dir, env: { DB_PORT: "5432", CACHE_PORT: "6379" } });
    const check = `process.exit(process.env.DB_PORT === "5432" ? 3 : 4)`;
    expect((await box.lam(["run", "--", "node", "-e", check])).code).toBe(3);
  });

  it("AC-04.6: runs npm, which is a .cmd file on Windows", async () => {
    const box = await project();
    realChildren(box);
    await box.ok("run", "--", "npm", "--version");
  });

  it("AC-04.10: names variables it replaces, without their values", async () => {
    const box = await project();
    const seen = realChildren(box);
    const name = process.platform === "win32" ? "Database_Url" : "DATABASE_URL";
    box.env[name] = "from-the-host";
    const { stderr } = await box.ok("run", "--", "node", "-e", "0");
    expect(stderr).toContain(`replaced variables of your environment: ${name}`);
    expect(stderr).not.toMatch(/from-the-host|s3cret/);
    const names = Object.keys(seen[0]!.env).filter((key) => key.toLowerCase() === "database_url");
    expect(names).toEqual(["DATABASE_URL"]);
  });

  it("AC-04.12: respects the profile, and starts nothing with --no-up", async () => {
    const box = await project(
      `${ASSETS}env:\n  vars: { BOTH: "\${assets.db.outputs.port}-\${assets.cache.outputs.port}" }\nprofiles: { small: [cache] }\n`,
    );
    const seen = realChildren(box);
    const scoped = await box.ok("run", "--profile", "small", "--", "node", "-e", "0");
    expect(scoped.stderr).toContain("BOTH is left out: it refers to db");
    expect(Object.keys(ids(box))).toEqual(["cache/main"]);
    expect(seen[0]!.env).toHaveProperty("CACHE_PORT", "6379");
    expect(seen[0]!.env).not.toHaveProperty("DATABASE_URL");
    expect(seen[0]!.env).not.toHaveProperty("BOTH");

    const calls = box.runtime.calls.length;
    const idle = await box.ok("run", "--no-up", "--", "node", "-e", "0");
    expect(idle.stderr).toContain("db is left out: it has not been started yet");
    expect(seen[1]!.env).not.toHaveProperty("DB_PORT");
    expect(box.runtime.calls.slice(calls).join()).not.toMatch(/create|start|prepare/);
    const env = await box.ok("env", "--profile", "small");
    expect(env.stdout).toBe(`${GENERATED_HEADER}\nCACHE_PORT=6379\n`);
    expect(env.stderr).toContain("BOTH is left out");
  });
});

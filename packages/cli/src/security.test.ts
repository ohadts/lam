import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Sandbox } from "./sandbox.test-support.js";

const SECRET = "hunter2 & s3cret/ü";

const manifest = (main: string, rest = "") => `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: db, version: 1.0.0 }
spec:
  parameters:
    password: { type: string, secret: true, default: "" }
  services:
    main:
      image: example/db:1
      volumes: [{ name: data, path: /data }]
      ports: [{ name: http, container: 80 }]
      readiness: { exec: [ready], interval: 10ms, timeout: 1s, retries: 2 }
${main}
  outputs:
    password: { value: "\${params.password}", secret: true }
    url: { value: "http://u:\${params.password | urlencode}@\${service.main.host}", secret: true }
  env: { common: { DB_URL: "\${outputs.url}" } }
${rest}`;

async function project(main = "", rest = "", withs = "{}"): Promise<Sandbox> {
  const box = await Sandbox.project(
    `assets: { db: { use: ./db.lam.yaml, with: ${withs} } }
env: { outputs: [{ path: .env.lam, format: dotenv }] }
`,
  );
  await box.write("db.lam.yaml", manifest(main, rest));
  await mkdir(join(box.root, "outside"));
  await writeFile(join(box.root, "outside", "private.txt"), "private");
  // A junction needs no special rights on Windows.
  await symlink(join(box.root, "outside"), join(box.dir, "link"), "junction");
  return box;
}

describe("AC-12.11: what an asset may reach", () => {
  const hook = (action: string) => `  hooks: { postStart: [${action}] }`;
  const cases: [string, string, string][] = [
    [
      "mounts the Docker socket",
      "      mounts: [{ source: /var/run/docker.sock, target: /s }]",
      "",
    ],
    ["mounts a folder above", "      mounts: [{ source: ../outside, target: /x }]", ""],
    ["mounts to write", "      mounts: [{ source: ./link, target: /x, readOnly: false }]", ""],
    [
      "copies a file from above",
      "      files: [{ source: ../outside/private.txt, target: /x }]",
      "",
    ],
    ["copies through a link", "      files: [{ source: ./link/private.txt, target: /x }]", ""],
    ["wants privileges", "      privileged: true", ""],
    ["wants the network of the host", "      network_mode: host", ""],
    ["adds capabilities", "      cap_add: [SYS_ADMIN]", ""],
    ["runs a program on the host", "", hook("{ run: [calc.exe] }")],
    ["runs a hook elsewhere", "", hook("{ exec: { service: other, command: [x] } }")],
    ["loads a generator from above", "", "  generator: ../outside/generate.mjs"],
  ];
  it("the asset of these cases starts without them", async () => {
    await (await project()).ok("up");
  });

  it.each(cases)("nothing starts when it %s", async (_, main, rest) => {
    const box = await project(main, rest);
    const { code, stderr } = await box.lam(["up", "--yes", "--allow-generators"]);
    expect(stderr).toMatch(
      /LAM_E_(PATH_ESCAPE|MANIFEST_FORBIDDEN|KEY_UNKNOWN|SCHEMA_INVALID|REFERENCE_UNKNOWN)/,
    );
    expect(code).toBe(3);
    expect(box.runtime.containers.size).toBe(0);
  });
});

it.each(["../outside/private.txt", "./link/private.txt"])(
  "AC-12.11: a hook does not copy %s into a container",
  async (from) => {
    const hooks = `  hooks: { postStart: [{ copyTo: { service: main, from: ${from}, to: /x } }] }`;
    const box = await project("", hooks);
    const { code, stderr } = await box.lam(["up"]);
    expect(stderr).toMatch(/LAM_E_HOOK_FAILED.*(outside the project|a link that leaves)/);
    expect(code).toBe(8);
    expect(box.runtime.calls.filter((call) => call.startsWith("copy"))).toEqual([]);
  },
);

it("AC-12.11: secrets stay out of messages, plans, errors, logs and files to commit", async () => {
  const failing = `  hooks: { postStart: [{ name: login, exec: { service: main, command: [login, "\${params.password}"] } }] }`;
  const box = await project("", failing, `{ password: ${JSON.stringify(SECRET)} }`);
  const shown: string[] = [];
  const run = async (...args: string[]) => {
    const { code, stdout, stderr } = await box.lam(args);
    shown.push(stdout, stderr);
    return code;
  };
  // The program repeats what it was given, as many do when they fail.
  box.runtime.onExec = (_, command) =>
    command[0] === "login"
      ? { exitCode: 1, stderr: `cannot log in with ${command[1]}` }
      : { exitCode: 0 };
  expect(await run("up", "--debug"), shown.join("\n")).not.toBe(0);
  box.runtime.onExec = () => ({ exitCode: 0 });
  expect(await run("up", "--debug"), shown.join("\n")).toBe(0);
  for (const args of ["plan", "diff --json", "status --json", "outputs db", "list --json"]) {
    await run(...args.split(" "));
  }
  await run("snapshot", "db", "one", "--debug");
  await run("doctor", "--json");

  const spellings = [SECRET, encodeURIComponent(SECRET), JSON.stringify(SECRET).slice(1, -1)];
  const output = shown.join("\n");
  expect(output).toContain("cannot log in with");
  const files = await box.snapshot();
  const committed = ["lam.lock", "db.lam.yaml"].map((name) => files[join("My Shop", name)]);
  const logs = Object.entries(files).filter(([name]) => name.endsWith(".log"));
  for (const text of [output, ...committed, ...logs.map(([, content]) => content)]) {
    for (const spelling of spellings) expect(text).not.toContain(spelling);
  }
  // The application gets it, in a file that Git ignores.
  expect(files[join("My Shop", ".env.lam")]).toContain(encodeURIComponent(SECRET));
  expect(files[join("My Shop", ".gitignore")]).toContain(".env.lam");
});

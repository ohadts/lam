import { ERROR_CODES, type LamErrorCode, LamError } from "@lam/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REASONS } from "./reasons.js";
import { Reporter } from "./reporter.js";
import { Sandbox } from "./sandbox.test-support.js";

const WEB = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: web, version: 1.0.0 }
spec:
  parameters: { token: { type: string, default: hunter2secret, secret: true } }
  services:
    main:
      image: example/web:1
      env: { TOKEN: "\${params.token}" }
      ports: [{ name: http, container: 80, preferredHost: 8123 }]
      readiness: { exec: [ready], interval: 10ms }
  outputs: { url: "http://user:\${params.token}@\${service.main.host}" }
  env: { common: { WEB_URL: "\${outputs.url}" } }
`;
async function project(): Promise<Sandbox> {
  const box = await Sandbox.project(
    "assets: { web: { use: ./web.lam.yaml } }\nenv: { outputs: [{ format: dotenv, path: .env.lam }] }\n",
  );
  await box.write("web.lam.yaml", WEB);
  box.env.LANG = "en_US.UTF-8";
  return box;
}

afterEach(() => vi.restoreAllMocks());

describe("failures", () => {
  it("AC-11.13: say what happened, why, and what to do", async () => {
    const box = await Sandbox.create();
    expect(await box.lam(["list"])).toEqual({
      code: 3,
      stdout: "",
      stderr: expect.stringMatching(
        /^[x✖] LAM_E_PROJECT_NOT_FOUND: .+\n {2}why: {2}commands work on the project of the current folder\n {2}hint: run lamctl init .+\n$/,
      ) as string,
    });
  });

  it("explain the reason of fifteen problems, in one line without a full stop", () => {
    const reasons = Object.entries(REASONS);
    expect(reasons).toHaveLength(15);
    for (const [code, reason] of reasons) {
      expect(reason, code).toMatch(/^[a-z].*[^.]$|^lamctl .*[^.]$/);
      const { hint } = ERROR_CODES[code as LamErrorCode];
      expect(reason).not.toBe(hint);
    }
  });

  it("AC-11.13: every code ends the process with the exit code of its group", () => {
    for (const [code, { exitCode, hint }] of Object.entries(ERROR_CODES)) {
      let text = "";
      const write = (part: string): void => void (text += part);
      const options = { json: false, quiet: true, verbose: false, debug: false };
      const output = { stdout: { write }, stderr: { write }, color: false, unicode: false };
      const reporter = new Reporter({ ...options, ...output });
      expect(reporter.fail(new LamError(code as LamErrorCode, "it broke"))).toBe(exitCode);
      expect(text).toContain(`x ${code}: it broke\n`);
      expect(text).toContain(`  hint: ${hint}\n`);
    }
  });

  it("AC-11.5: suggest what was probably meant", async () => {
    const box = await project();
    await box.ok("up");
    for (const [args, name] of [
      [["stauts"], "status"],
      [["up", "--profil", "x"], "--profile"],
      [["mock", "recrod", "x"], "record"],
      [["up", "wbe"], "web"],
      [["logs", "wbe"], "web"],
      [["info", "postgers"], "postgres"],
      [["install", "rabitmq"], "rabbitmq"],
    ] as const) {
      const { code, stderr } = await box.lam([...args]);
      expect(stderr, args.join(" ")).toContain(`did you mean \`${name}\`?`);
      if (args[0] === "stauts") expect(code).toBe(2);
    }
  });
});

describe("output", () => {
  it("AC-11.13: --quiet and --json keep to what they promise", async () => {
    const box = await project();
    const quiet = await box.ok("up", "--quiet");
    expect(quiet.stderr).toBe("");
    expect(quiet.stdout).toMatch(/^SERVICE .*\nweb\/main .*\n\nVariables: .env.lam\n$/);
    const json = await box.ok("up", "--json");
    expect(json.stderr).toBe("");
    expect(JSON.parse(json.stdout)).toMatchObject({ services: [{ service: "web/main" }] });
    const failed = await box.lam(["up", "nope", "--json"]);
    expect(failed.stderr).toBe("");
    expect(JSON.parse(failed.stdout)).toEqual({
      error: {
        code: "LAM_E_SELECTION_INVALID",
        message: expect.any(String) as string,
        hint: expect.any(String) as string,
      },
    });
  });

  it("AC-11.13: streams print one JSON document per line", async () => {
    const box = await project();
    await box.ok("up");
    box.runtime.logLines.set(
      "web/main",
      ["one", 'two "quoted"'].map((line) => ({
        service: "web/main",
        stream: "stdout" as const,
        time: "2026-01-01T00:00:00Z",
        line,
      })),
    );
    const { stdout } = await box.ok("logs", "--json");
    const lines = stdout.split("\n");
    expect(lines.pop()).toBe("");
    expect(lines.map((line) => (JSON.parse(line) as { line: string }).line)).toEqual([
      "one",
      'two "quoted"',
    ]);
  });

  it("AC-11.13: colors only appear in a terminal, and never with NO_COLOR", async () => {
    const box = await project();
    for (const args of [["up"], ["status"], ["nope"], ["diff"], ["doctor"]]) {
      const { stdout, stderr } = await box.lam(args);
      expect(stdout + stderr).not.toContain("\u001B");
    }
  });

  it("AC-11.13: a secret never appears, except where it is asked for", async () => {
    const box = await project();
    const all: string[] = [];
    for (const args of [
      ["up", "--debug"],
      ["status", "--json"],
      ["list", "--json"],
      ["info", "web", "--json"],
      ["plan"],
      ["diff", "--json"],
      ["outputs", "web"],
      ["install", "./web.lam.yaml", "--as", "two", "--with", "token=[1]", "--debug"],
      ["restart", "--debug", "--json"],
    ]) {
      const { stdout, stderr } = await box.lam(args);
      all.push(stdout, stderr);
    }
    for (const [path, text] of Object.entries(await box.snapshot())) {
      if (path.endsWith(".log")) all.push(text);
    }
    expect(all.join("\n")).not.toContain("hunter2secret");
    expect(all.join("\n")).toContain("••••");
    expect((await box.ok("outputs", "web", "--show-secrets")).stdout).toContain("hunter2secret");
  });
});

import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const RULE = "@typescript-eslint/no-restricted-imports";
const root = fileURLToPath(new URL("../../", import.meta.url));
const eslint = new ESLint({ cwd: root });

/** Lint `code` as if it were the content of an existing file, and return the violated rules. */
async function lint(file: string, code: string): Promise<(string | null)[]> {
  const [result] = await eslint.lintText(code, { filePath: `${root}${file}` });
  const messages = result?.messages ?? [];
  // A parse failure would hide every rule violation and make the "allowed" cases pass.
  expect(messages.filter((message) => message.fatal)).toEqual([]);
  return messages.map((message) => message.ruleId);
}

const CORE = "packages/core/src/index.ts";

describe("AC-00.3: dependency direction", () => {
  it("the lint config for core contains the rule", async () => {
    const config = (await eslint.calculateConfigForFile(`${root}${CORE}`)) as unknown as {
      rules: Record<string, [number, { patterns: { regex: string }[] }]>;
    };
    const [severity, options] = config.rules[RULE]!;
    expect(severity).toBe(2);
    expect(options.patterns.map((pattern) => pattern.regex)).toContain("^@lam/cli(/|$)");
  });

  it.each([
    [CORE, `export * from "@lam/cli";`],
    [CORE, `import "@lam/cli";`],
    [CORE, `import type { X } from "@lam/cli"; export type Y = X;`],
    [CORE, `export * from "../../cli/src/index.js";`],
    ["packages/core/src/index.test.ts", `import "@lam/testkit";`],
    ["packages/runtime-docker/src/index.ts", `import "@lam/catalog";`],
    ["packages/catalog/src/index.ts", `import { NPM_SCOPE } from "@lam/core"; void NPM_SCOPE;`],
    ["packages/testkit/src/index.ts", `import "@lam/cli";`],
    ["packages/cli/src/index.ts", `import "@lam/testkit";`],
  ])("%s rejects: %s", async (file, code) => {
    expect(await lint(file, code)).toContain(RULE);
  });

  it.each([
    ["packages/cli/src/index.ts", `import "@lam/core"; import "@lam/runtime-docker";`],
    ["packages/cli/src/program.test.ts", `import "@lam/testkit";`],
    ["packages/catalog/src/index.ts", `import type { X } from "@lam/core"; export type Y = X;`],
  ])("%s allows: %s", async (file, code) => {
    expect(await lint(file, code)).not.toContain(RULE);
  });
});

describe("AC-00.4: only the runtime may spawn processes", () => {
  it.each([
    [CORE, `import "execa";`],
    [CORE, `import "node:child_process";`],
    [CORE, `import "child_process";`],
    ["packages/cli/src/program.ts", `import "execa";`],
    ["packages/catalog/src/index.ts", `import "execa";`],
  ])("%s rejects: %s", async (file, code) => {
    expect(await lint(file, code)).toContain(RULE);
  });

  it("core rejects a dynamic import", async () => {
    expect(await lint(CORE, `await import("execa");`)).toContain("no-restricted-syntax");
  });

  it("runtime-docker may import execa", async () => {
    expect(await lint("packages/runtime-docker/src/index.ts", `import "execa";`)).not.toContain(
      RULE,
    );
  });

  it("cli/src/run may spawn, the rest of cli may not", async () => {
    const bansExeca = async (file: string) =>
      JSON.stringify(await eslint.calculateConfigForFile(`${root}${file}`)).includes(
        "child_process|execa",
      );
    expect(await bansExeca("packages/cli/src/run/index.ts")).toBe(false);
    expect(await bansExeca("packages/cli/src/program.ts")).toBe(true);
  });
});

describe("AC-09.1: only the NetworkGate leads to the outside", () => {
  const CLI = "packages/cli/src/program.ts";
  const RESOLVER = "packages/core/src/resolve/resolver.ts";

  it.each([
    [CORE, `import "node:https";`],
    [CORE, `import "node:dns/promises";`],
    [CORE, `import "undici";`],
    [RESOLVER, `import { connect } from "node:net"; void connect;`],
    [CLI, `import "node:http";`],
    ["packages/cli/src/run/child.ts", `import "node:https";`],
    ["packages/runtime-docker/src/images.ts", `import "node:https";`],
    ["packages/catalog/src/index.ts", `import "node:https";`],
  ])("%s rejects: %s", async (file, code) => {
    expect(await lint(file, code)).toContain(RULE);
  });

  it.each([
    [CORE, `await import("node:https");`],
    [CORE, `await import("node:dns/promises");`],
    [CLI, `await fetch("https://example.com");`],
    [CLI, `new WebSocket("wss://example.com");`],
    ["packages/runtime-docker/src/images.ts", `await fetch("https://example.com");`],
    [CLI, `declare const images: { pull(): void }; images.pull();`],
    [CLI, `declare const runtime: { images: { pull(): void } }; runtime.images.pull();`],
    [RESOLVER, `declare const releases: { fetch(): void }; releases.fetch();`],
    [RESOLVER, `declare const source: { fetch(): void }; source.fetch();`],
  ])("%s rejects the call: %s", async (file, code) => {
    expect(await lint(file, `${code} export {};`)).toContain("no-restricted-syntax");
  });

  it.each([
    [
      CLI,
      `declare const gate: { request(run: () => void): void }; declare const images: { pull(): void };
       gate.request(() => images.pull());`,
    ],
    ["packages/core/src/net/download.ts", `import { get } from "node:https"; void get;`],
    ["packages/core/src/engine/probes.ts", `import { connect } from "node:net"; void connect;`],
  ])("%s allows: %s", async (file, code) => {
    const rules = await lint(file, `${code} export {};`);
    expect(rules).not.toContain(RULE);
    expect(rules).not.toContain("no-restricted-syntax");
  });
});

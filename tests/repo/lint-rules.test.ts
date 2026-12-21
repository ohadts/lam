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

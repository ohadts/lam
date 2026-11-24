import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const eslint = new ESLint({ cwd: root });

async function restrictedImportMessages(file: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: `${root}${file}` });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === "@typescript-eslint/no-restricted-imports")
    .map((m) => m.message);
}

describe("lint dependency rules", () => {
  it("AC-00.3: importing @lam/cli from @lam/core fails lint", async () => {
    const msgs = await restrictedImportMessages(
      "packages/core/src/index.ts",
      'import "@lam/cli";\nexport const x = 1;\n',
    );
    expect(msgs.join("\n")).toContain("@lam/cli");
  });

  it("AC-00.3: the lint config for core contains the dependency rule", async () => {
    const config = (await eslint.calculateConfigForFile("packages/core/src/index.ts")) as {
      rules: Record<string, [unknown, { paths: { name: string }[] }]>;
    };
    const rule = config.rules["@typescript-eslint/no-restricted-imports"];
    expect(rule?.[1].paths.map((p) => p.name)).toContain("@lam/cli");
  });

  it("AC-00.4: importing execa in packages/core fails lint", async () => {
    const msgs = await restrictedImportMessages(
      "packages/core/src/index.ts",
      'import { execa } from "execa";\nexport const x = execa;\n',
    );
    expect(msgs.length).toBeGreaterThan(0);
  });

  it("allows execa in runtime-docker", async () => {
    const msgs = await restrictedImportMessages(
      "packages/runtime-docker/src/index.ts",
      'import { execa } from "execa";\nexport const x = execa;\n',
    );
    expect(msgs).toEqual([]);
  });

  it("catalog may import @lam/core types only", async () => {
    const file = "packages/catalog/src/index.ts";
    expect(
      await restrictedImportMessages(
        file,
        'import type { X } from "@lam/core";\nexport type Y = X;\n',
      ),
    ).toEqual([]);
    expect(
      await restrictedImportMessages(file, 'import { X } from "@lam/core";\nexport const y = X;\n'),
    ).not.toEqual([]);
  });
});

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { expect, it } from "vitest";

const root = new URL("../../", import.meta.url);

it("AC-00.1: verify runs lint, typecheck, unit and integration tests", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as {
    scripts: Record<string, string>;
  };
  expect(Object.keys(scripts)).toEqual(
    expect.arrayContaining(["build", "test:e2e", "test:smoke", "format"]),
  );
  expect(scripts.verify?.split(" && ")).toEqual([
    "pnpm run lint",
    "pnpm run typecheck",
    "pnpm run test:unit",
    "pnpm run test:integration",
  ]);
});

it("AC-00.5: without Docker the integration tests are skipped and exit 0", async () => {
  // Same command as `pnpm test:integration`, without needing pnpm on PATH.
  const vitest = fileURLToPath(new URL("node_modules/vitest/vitest.mjs", root));
  // Few workers, because other tests run at the same time.
  const args = [vitest, "run", "--project", "integration", "--maxWorkers=2"];
  const result = await execa(process.execPath, args, {
    cwd: fileURLToPath(root),
    // CI makes vitest color its output, which the patterns below do not expect.
    env: { LAM_TEST_DOCKER: "off", NO_COLOR: "1" },
    reject: false,
  });
  expect(result.stdout).toContain("SKIPPED: Docker not available");
  expect(result.stdout).toMatch(/Tests\s+\d+ skipped/);
  expect(result.exitCode).toBe(0);
  // It loads every Docker test, which took over a minute on a busy Mac of GitHub.
}, 180_000);

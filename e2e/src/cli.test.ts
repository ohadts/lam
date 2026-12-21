import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { expect, it } from "vitest";

const cliDir = new URL("../../packages/cli/", import.meta.url);
const cliPath = fileURLToPath(new URL("dist/cli.js", cliDir));
const lam = (...args: string[]) => execa(process.execPath, [cliPath, ...args]);

it("AC-00.2: --version prints the version from packages/cli/package.json", async () => {
  const manifest = JSON.parse(readFileSync(new URL("package.json", cliDir), "utf8")) as {
    version: string;
  };
  expect((await lam("--version")).stdout).toBe(manifest.version);
});

it("--help prints usage", async () => {
  expect((await lam("--help")).stdout).toContain("Usage: lam");
});

it("the built file starts with a node shebang", () => {
  expect(readFileSync(cliPath, "utf8")).toMatch(/^#!\/usr\/bin\/env node\n/);
});

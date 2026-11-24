import { execa } from "execa";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const cli = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));
const pkg = JSON.parse(
  readFileSync(new URL("../packages/cli/package.json", import.meta.url), "utf8"),
) as { version: string };

it("AC-00.2: lam --version prints the cli package version", async () => {
  const { stdout } = await execa("node", [cli, "--version"]);
  expect(stdout.trim()).toBe(pkg.version);
});

it("lam --help works", async () => {
  const { stdout } = await execa("node", [cli, "--help"]);
  expect(stdout).toContain("Usage: lam");
});

it("dist/cli.js starts with a shebang", () => {
  expect(readFileSync(cli, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
});

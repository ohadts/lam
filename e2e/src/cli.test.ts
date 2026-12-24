import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ListOutputSchema, fixtureDigests } from "@lam/testkit";
import { execa } from "execa";
import { expect, it, onTestFinished } from "vitest";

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

it("AC-02.12: the built binary initialises a project, installs an asset and lists it", async () => {
  const root = await mkdtemp(join(tmpdir(), "lam-e2e-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const images = join(root, "images.json");
  await writeFile(images, JSON.stringify(fixtureDigests(["postgres:16-alpine"])));
  const run = (...args: string[]) =>
    execa(process.execPath, [cliPath, ...args], {
      cwd: root,
      env: { LAM_RUNTIME: "fake", LAM_FAKE_IMAGES: images, LAM_HOME: join(root, "home") },
    });
  await run("init", "--name", "shop");
  await run("install", "postgres@16", "--as", "db");
  const { stdout } = await run("list", "--json");
  expect(ListOutputSchema.parse(JSON.parse(stdout)).instances).toMatchObject([
    { name: "db", asset: "postgres", version: "16", source: "builtin" },
  ]);
  expect((await run("list")).stdout).toContain("postgres@16");
  const failed = await execa(process.execPath, [cliPath, "nope"], { reject: false });
  expect(failed.exitCode).toBe(2);
});

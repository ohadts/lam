import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { describeDocker, fixtureDigests } from "@lam/testkit";
import { execa } from "execa";
import { afterAll, beforeAll, expect, inject, it } from "vitest";
import { packageFiles } from "../../scripts/release/package.js";
import { root } from "../../scripts/release/criteria.js";

const name = `lam-test-package-${randomBytes(4).toString("hex")}`;
const IMAGE = "node:20-slim";

/** What a user gets: the packed CLI, installed with npm on a computer that has nothing but Node. */
describeDocker("the packed CLI", () => {
  const run = async (script: string, options: { reject?: boolean } = {}) =>
    execa("docker", ["exec", name, "sh", "-ec", script], options);
  let installed: string;

  beforeAll(async () => {
    await execa("docker", [
      ...["run", "--detach", "--rm", "--name", name, "--label", "dev.lam.test=true"],
      ...["--workdir", "/work", IMAGE, "sleep", "900"],
    ]);
    await execa("docker", ["cp", inject("lamPackage"), `${name}:/lam-cli.tgz`]);
    await run("npm install --global --no-audit --no-fund /lam-cli.tgz");
    installed = `${(await run("npm root --global")).stdout}/@lam/cli`;
  });
  afterAll(() => execa("docker", ["rm", "--force", name], { reject: false }));

  it("AC-12.2: starts, and installs assets with the fake runtime", async () => {
    const files = await packageFiles(inject("lamPackage"));
    const { version } = JSON.parse(files.get("package.json")!.toString()) as { version: string };
    expect((await run("lam --version")).stdout).toBe(version);
    const images = JSON.stringify(fixtureDigests(["postgres:16-alpine", "redis:7-alpine"]));
    await run(`echo '${images}' > /images.json`);
    const fake = "export LAM_RUNTIME=fake LAM_FAKE_IMAGES=/images.json LAM_HOME='/home/ü x'; ";
    await run(`${fake} lam init --name shop; lam install postgres@16 --as db; lam install redis@7`);
    const { stdout } = await run(`${fake} lam list --json`);
    expect(JSON.parse(stdout)).toMatchObject({
      instances: [
        { name: "db", asset: "postgres", source: "builtin" },
        { name: "redis", asset: "redis", source: "builtin" },
      ],
    });
    const refused = await run(`${fake} lam up`, { reject: false });
    expect(refused.stderr).toContain("LAM_E_RUNTIME_UNAVAILABLE");
    expect(refused.exitCode).toBe(4);
  });

  it("AC-12.3: is small and starts quickly", async () => {
    // Everything npm installed for it, with its dependencies.
    const { stdout } = await run(`du -sb ${installed} | cut -f1`);
    const megabytes = Number(stdout) / 1024 ** 2;
    const script = `const { spawnSync } = require("child_process"); const times = [];
      for (let i = 0; i < 9; i++) { const start = performance.now();
        spawnSync("lam", ["--version"]); times.push(performance.now() - start); }
      console.log(times.map(Math.round).join(" "))`;
    const times = (await run(`node -e '${script}'`)).stdout.split(" ").map(Number);
    const median = [...times].sort((a, b) => a - b)[4]!;
    console.info(
      `installed: ${megabytes.toFixed(1)} MB, lam --version: ${median} ms (${times.join(", ")})`,
    );
    expect(megabytes).toBeLessThan(15);
    expect(median).toBeLessThan(300);
  });

  it("AC-12.9: contains schemas, definitions, generators and the files next to them", async () => {
    const found = new Set((await run(`cd ${installed}; find . -type f`)).stdout.split("\n"));
    const catalog = join(root, "packages/catalog/assets");
    const entries = await readdir(catalog, { recursive: true, withFileTypes: true });
    const sources = entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(catalog.length + 1))
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => !path.endsWith("/test.spec.ts") && !path.includes("/fixtures/"));
    expect(sources.filter((path) => path.endsWith(".mjs")).length).toBeGreaterThan(3);
    for (const path of [
      ...sources.map((source) => `dist/assets/${source}`),
      ...["dist/release-index.json", "LICENSE", "README.md"],
      ...["schema/asset.v1.json", "schema/project.v1.json"],
    ]) {
      expect(found, path).toContain(`./${path}`);
    }
    expect(
      [...found].filter((path) =>
        /\.(test|spec)\.|fixtures|\.env|\/src\//.test(path.replace(/^\.\/node_modules.*/, "")),
      ),
    ).toEqual([]);

    // The address in new files leads to a file of this package.
    const { stdout } = await run(
      "export LAM_RUNTIME=fake; mkdir -p /new; cd /new; lam init >&2; lam asset new thing >&2; cat $(find . -name '*.lam.yaml')",
    );
    const [, path] = /\$schema=https:\/\/unpkg\.com\/@lam\/cli@1\/(\S+)/.exec(stdout)!;
    const schema = JSON.parse((await run(`cat ${installed}/${path}`)).stdout) as object;
    expect(schema).toHaveProperty("properties.spec");
    expect(
      (await run("cd /new; LAM_RUNTIME=fake lam asset validate $(find . -name '*.lam.yaml')"))
        .exitCode,
    ).toBe(0);
  });
});

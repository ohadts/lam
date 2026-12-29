import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execa } from "execa";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ReleaseIndex } from "../../packages/core/src/index.js";
import { writeTarGz } from "../../packages/core/src/util/tar.js";
import {
  type Report,
  definedCriteria,
  idsIn,
  parseProgress,
  root,
  stageFiles,
  summarize,
} from "../../scripts/release/criteria.js";
import {
  type Release,
  SMOKE_FIELDS,
  SMOKE_RUNS,
  parseSmoke,
  problemsOf,
} from "../../scripts/release/gate.js";
import { indexProblems } from "../../scripts/release/index-check.js";
import { packageDigest } from "../../scripts/release/package.js";

const read = (path: string) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
const json = (path: string) =>
  JSON.parse(read(path)) as { version: string; dependencies?: Record<string, string> };

/** Text of every test file, by path. */
function testFiles(): Map<string, string> {
  const found = new Map<string, string>();
  for (const folder of ["packages", "tests", "e2e"]) {
    const entries = readdirSync(join(root, folder), { recursive: true, encoding: "utf8" });
    for (const entry of entries) {
      const path = `${folder}/${entry.replaceAll("\\", "/")}`;
      if (/node_modules|\/dist\//.test(path)) continue;
      if (/\.(test|spec)\.ts$|conformance\.ts$/.test(path)) found.set(path, read(path));
    }
  }
  return found;
}

/** First texts of `it(…)` and the like, and names of the checks of an asset. Comments do not count. */
const namesIn = (text: string): string[] =>
  text
    .replace(/^\s*\/\/.*$/gm, "")
    .match(/\(\s*(["'`])AC-[^\n]*?\1|(async|title:) "AC-[^"\n]*"/g) ?? [];

describe("AC-12.8: acceptance criteria", () => {
  const criteria = definedCriteria(stageFiles());

  it("have an ID of their own, and a test that names it", () => {
    expect(criteria.size).toBeGreaterThan(200);
    const named = new Set([...testFiles().values()].flatMap(namesIn).flatMap(idsIn));
    expect([...criteria.keys()].filter((id) => !named.has(id))).toEqual([]);
    const elsewhere = [...testFiles()].filter(([path]) => !path.endsWith("release.test.ts"));
    const unknown = elsewhere.flatMap(([, text]) => idsIn(text)).filter((id) => !criteria.has(id));
    expect(unknown).toEqual([]);
    expect(() =>
      definedCriteria([
        ["a.md", "- **AC-01.1** one\n"],
        ["b.md", "- **AC-01.1** two\n"],
      ]),
    ).toThrow("AC-01.1 is defined in a.md and in b.md");
  });

  it("AC-12.7: no stage waits for Docker, a JDK or Maven", () => {
    const { stages } = parseProgress(read("PROGRESS.md"));
    expect([...stages.keys()]).toEqual(
      [...Array(13).keys()].map((n) => String(n).padStart(2, "0")),
    );
    for (const [stage, status] of stages) {
      expect(status, `stage ${stage}`).toMatch(/^(done|done \(human-pending\)|in-progress)$/);
    }
  });

  it("limits for coverage are checked in CI", () => {
    const config = read("vitest.config.ts");
    expect(config).toContain('"packages/core/src/**": { lines: 90 }');
    expect(config).toContain('"packages/cli/src/**": { lines: 75 }');
    expect(read(".github/workflows/ci.yml")).toContain("run: pnpm test:coverage");
    // AC-12.1: the random input runs with the unit tests, in CI as everywhere.
    expect(read(".github/workflows/ci.yml")).toContain("run: pnpm test:unit");
  });
});

it("AC-12.4: no dependency that users install has a license that binds their code", () => {
  const licenses = new Map<string, string>();
  const visit = (folder: string, names: string[]): void => {
    for (const name of names) {
      let from = folder;
      while (!existsSync(join(from, "node_modules", name, "package.json"))) {
        if (dirname(from) === from) throw new Error(`${name} is not installed`);
        from = dirname(from);
      }
      const dir = realpathSync(join(from, "node_modules", name));
      if (licenses.has(dir)) continue;
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
        license?: string;
        dependencies?: Record<string, string>;
        optionalDependencies?: Record<string, string>;
      };
      licenses.set(dir, `${name}: ${manifest.license}`);
      visit(dir, Object.keys(manifest.dependencies ?? {}));
    }
  };
  const cli = json("packages/cli/package.json").dependencies!;
  visit(join(root, "packages/cli"), Object.keys(cli));
  expect(licenses.size).toBeGreaterThan(10);
  const allowed = /: (MIT|ISC|Apache-2\.0|BSD-[23]-Clause|0BSD|BlueOak-1\.0\.0)$/;
  expect([...licenses.values()].filter((line) => !allowed.test(line))).toEqual([]);

  // What is bundled into the program needs its dependencies there as well.
  for (const name of ["core", "runtime-docker", "catalog"]) {
    const own = Object.keys(json(`packages/${name}/package.json`).dependencies ?? {});
    for (const dependency of own.filter((other) => !other.startsWith("@lam/"))) {
      expect(cli, `${dependency} of ${name}`).toHaveProperty([dependency]);
    }
  }
});

describe("AC-12.5: the release workflow", () => {
  const workflow = read(".github/workflows/release.yml");

  it("tests, packs, tries out and only then publishes, with provenance", () => {
    const jobs = workflow.split(/^ {2}(?=\w+:$)/m);
    const job = (name: string) => jobs.find((text) => text.startsWith(`${name}:`))!;
    expect(job("checks")).toContain("uses: ./.github/workflows/ci.yml");
    expect(job("package")).toMatch(/npm publish .*--dry-run/);
    expect(job("gate")).toContain("needs: [checks, package]");
    expect(job("gate")).toContain("pnpm release:gate");
    expect(job("publish")).toContain("needs: gate");
    expect(job("publish")).toContain("--provenance");
    expect(job("publish")).toContain("gh release create");
    expect(workflow.match(/npm publish/g)).toHaveLength(2);
    // Text from outside only reaches scripts through variables.
    expect(workflow).not.toMatch(/run: .*\$\{\{/);
  });

  it("publishes without a token, as npm's trusted publisher", () => {
    const publish = workflow.slice(workflow.indexOf("\n  publish:\n"));
    expect(publish).toContain("id-token: write");
    expect(publish).toContain("environment: npm");
    expect(publish).toContain("runs-on: ubuntu-latest");
    // Node 24 brings an npm that can do it, Node 22 does not.
    expect(Number(/node-version: (\d+)/.exec(publish)![1])).toBeGreaterThanOrEqual(24);
    expect(workflow).not.toMatch(/NODE_AUTH_TOKEN|NPM_TOKEN|secrets\./);
  });

  it("finds the notes of the version in the changelog", () => {
    const { version } = json("packages/cli/package.json");
    expect(read("packages/cli/CHANGELOG.md")).toContain(`\n## ${version}\n`);
    expect(JSON.parse(read(".changeset/config.json"))).toMatchObject({ baseBranch: "main" });
  });
});

it("AC-12.6: the results of the smoke runs have a section for each system", () => {
  const sections = parseSmoke(read("docs/smoke-results/1.0.0.md"));
  for (const name of Object.keys(SMOKE_RUNS)) {
    const fields = sections.get(name)!;
    for (const field of SMOKE_FIELDS) expect(fields.has(field), `${name}: ${field}`).toBe(true);
    expect(fields.get("status")).toMatch(/^(pending human run|pass)$/);
  }
});

describe("AC-12.14: the gate", () => {
  const DIGEST = `sha256:${"a".repeat(64)}`;
  const SYSTEMS = {
    Linux: ["Ubuntu 24.04", "amd64", "bash"],
    "macOS (Apple Silicon)": ["macOS 26", "arm64", "zsh"],
    "Windows 11 (PowerShell)": ["Windows 11 Pro", "amd64", "PowerShell 7.5"],
    "Windows 11 (cmd)": ["Windows 11 Pro", "amd64", "cmd"],
  };
  const smoke = Object.entries(SYSTEMS)
    .map(
      ([name, [system, cpu, shell]]) => `## ${name}

| Field | Value |
| --- | --- |
| status | pass |
| date | 2027-01-15 |
| person | A. Tester |
| system | ${system} |
| cpu | ${cpu} |
| engine | 29.0.0 |
| node | 22.19.0 |
| shell | ${shell} |
| tarball | ${DIGEST} |
| evidence | run.txt |
`,
    )
    .join("\n");
  const PROGRESS = `| 03 | Runtime engine | done | abc | |
| 12 | Release | done | def | |
- [x] AC-03.4, AC-03.5 — somewhere
- [x] AC-12.6 — docs/smoke-results/1.0.0.md
`;
  const report = (status: string, name = "suite @docker AC-03.4, AC-03.5: works"): Report => ({
    testResults: [
      { name: "/r/packages/cli/src/a.test.ts", assertionResults: [{ fullName: name, status }] },
    ],
  });
  const check = (change: Partial<Release> & { progressText?: string; reports?: Report[] } = {}) =>
    problemsOf({
      tag: "v1.0.0",
      version: "1.0.0",
      digest: DIGEST,
      smoke,
      criteria: ["AC-03.4", "AC-03.5", "AC-12.6"],
      progress: parseProgress(change.progressText ?? PROGRESS),
      tests: summarize(change.reports ?? [report("passed")]),
      ...change,
    });

  it("lets a complete release through", () => {
    expect(check()).toEqual([]);
    // A test may need another system or a license. Once is enough.
    const skipped = report("skipped", "suite @docker [needs a license] AC-03.4, AC-03.5: works");
    expect(check({ reports: [skipped, report("passed")] })).toEqual([]);
  });

  it.each<[string, Parameters<typeof check>[0], string]>([
    ["another tag", { tag: "v1.0.1" }, "the tag v1.0.1"],
    ["no results", { smoke: undefined }, "docs/smoke-results/1.0.0.md is missing"],
    [
      "the template",
      {
        smoke: read("docs/smoke-results/1.0.0.md").replaceAll(
          /\| pass +\|/g,
          "| pending human run |",
        ),
      },
      "smoke run on macOS (Apple Silicon): pending human run",
    ],
    [
      "no run in cmd",
      { smoke: smoke.split("## Windows 11 (cmd)")[0]! },
      "Windows 11 (cmd): not recorded",
    ],
    ["a run on Intel", { smoke: smoke.replace("arm64", "amd64") }, 'cpu is "amd64"'],
    [
      "a run in WSL",
      { smoke: smoke.replace("| cmd |", "| bash in WSL |") },
      'shell is "bash in WSL"',
    ],
    [
      "a run on Windows 10",
      { smoke: smoke.replace("Windows 11 Pro", "Windows 10") },
      'system is "Windows 10"',
    ],
    ["no evidence", { smoke: smoke.replace("| run.txt |", "| |") }, "no value for evidence"],
    ["no person", { smoke: smoke.replace("| A. Tester |", "|  |") }, "no value for person"],
    ["another package", { digest: `sha256:${"b".repeat(64)}` }, "it was done with another package"],
    [
      "a dry run",
      { smoke: smoke.replace("| pass |", "| dry run |") },
      "smoke run on Linux: dry run",
    ],
    [
      "AC-12.6 open",
      { progressText: PROGRESS.replace("[x] AC-12.6", "[ ] AC-12.6") },
      "AC-12.6 is open",
    ],
    [
      "a stage that waits for Docker",
      { progressText: PROGRESS.replace("done | abc", "done (docker-pending) | abc") },
      "stage 03 is done (docker-pending)",
    ],
    [
      "a stage that waits for a JDK or Maven",
      { progressText: PROGRESS.replace("done | abc", "done (jdk-pending) | abc") },
      "stage 03 is done (jdk-pending)",
    ],
    [
      "a stage that waits for a person",
      { progressText: PROGRESS.replace("done | def", "done (human-pending) | def") },
      "stage 12 is done (human-pending)",
    ],
    ["no progress", { progressText: "" }, "PROGRESS.md has no stages"],
    ["no reports", { reports: [] }, "AC-03.4 has no test that passed"],
    ["product tests that did not run", { reports: [report("skipped")] }, "never carried out"],
    [
      "a failed test",
      { reports: [report("passed"), report("failed")] },
      "failed: packages/cli/src/a.test.ts",
    ],
  ])("refuses %s", (_, change, problem) => {
    expect(check(change).join("\n")).toContain(problem);
  });

  it("refuses this repository until the runs are recorded, and says so with its exit code", async () => {
    const dir = await mkdtemp(join(tmpdir(), "lam-gate-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const archive = join(dir, "lamctl.tgz");
    await writeTarGz(archive, [{ name: "package/package.json", content: Buffer.from("{}") }]);
    await mkdir(join(dir, "reports"));
    const args = ["--tag", "v0.0.1", "--package", archive, "--reports", join(dir, "reports")];
    const tsx = join(root, "node_modules/tsx/dist/cli.mjs");
    const gate = join(root, "scripts/release/gate.ts");
    const { exitCode, stderr } = await execa(process.execPath, [tsx, gate, ...args], {
      cwd: root,
      reject: false,
    });
    expect(stderr).toContain("v0.0.1 must not be published:");
    expect(stderr).toContain("- the tag v0.0.1 does not belong to version");
    expect(stderr).toContain("- AC-03.4 has no test that passed");
    expect(exitCode).toBe(1);
  });
});

it("AC-12.14: the digest of a package ignores only the order of its dependencies", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lam-digest-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  let count = 0;
  const digest = async (devDependencies: Record<string, string>, code = "1") => {
    const path = join(dir, `${count++}.tgz`);
    await writeTarGz(path, [
      { name: "package/package.json", content: Buffer.from(JSON.stringify({ devDependencies })) },
      { name: "package/dist/cli.js", content: Buffer.from(code) },
    ]);
    return packageDigest(path);
  };
  const first = await digest({ a: "1", b: "2" });
  expect(await digest({ b: "2", a: "1" })).toBe(first);
  expect(await digest({ a: "1", b: "3" })).not.toBe(first);
  expect(await digest({ a: "1" })).not.toBe(first);
  expect(await digest({ a: "1", b: "2" }, "2")).not.toBe(first);
});

describe("AC-12.15: the index of built-in assets", () => {
  const current = JSON.parse(read("packages/catalog/release-index.json")) as ReleaseIndex;

  it("may grow, but keeps everything an earlier release shipped", () => {
    const next = structuredClone(current);
    next.assets.postgres!["1.1.0"] = next.assets.redis!["1.0.0"]!;
    next.assets.fresh = { "1.0.0": next.assets.redis!["1.0.0"]! };
    expect(indexProblems(current, next)).toEqual([]);
    // The other way round, a version and an asset got lost.
    expect(indexProblems(next, current)).toEqual([
      "postgres 1.1.0 is no longer in the index",
      "fresh 1.0.0 is no longer in the index",
    ]);
  });

  it.each(["manifest", "generator"] as const)(
    "refuses another %s for a released version",
    (field) => {
      const next = structuredClone(current);
      next.assets.rabbitmq!["1.0.0"]![field] = `sha256:${"0".repeat(64)}`;
      expect(indexProblems(current, next)).toEqual([
        "rabbitmq 1.0.0 was released and has changed since",
      ]);
    },
  );
});

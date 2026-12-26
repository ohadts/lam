/**
 * Decides whether a version may be published (specs/06 §9). It never publishes anything itself.
 *
 *   tsx --conditions lam-source scripts/release/gate.ts --tag v1.0.0 --package lam-cli-1.0.0.tgz \
 *     --reports <folder with the JSON reports of vitest>
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { argv } from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  type Progress,
  type Report,
  type TestSummary,
  definedCriteria,
  parseProgress,
  root,
  stageFiles,
  summarize,
} from "./criteria.js";
import { packageDigest } from "./package.js";

/** The runs a person has to do, by the heading in the results, with what must be named there. */
export const SMOKE_RUNS = {
  Linux: { system: /linux|ubuntu|debian|fedora|arch|suse|alpine/i },
  "macOS (Apple Silicon)": { system: /macos/i, cpu: /arm64|apple/i },
  "Windows 11 (PowerShell)": { system: /windows 11/i, shell: /powershell|pwsh/i },
  "Windows 11 (cmd)": { system: /windows 11/i, shell: /cmd/i },
} satisfies Record<string, Record<string, RegExp>>;
export const SMOKE_FIELDS =
  "status date person system cpu engine node shell tarball evidence".split(" ");
/** This one is closed by the runs themselves. */
const SMOKE_CRITERION = "AC-12.6";

/** Tables of the results, by heading. */
export function parseSmoke(text: string): Map<string, Map<string, string>> {
  const sections = new Map<string, Map<string, string>>();
  for (const part of text.replaceAll("\r\n", "\n").split(/^## /m).slice(1)) {
    const heading = part.slice(0, part.indexOf("\n")).trim();
    const fields = new Map<string, string>();
    for (const [, name = "", value = ""] of part.matchAll(/^\| *(\w+) *\|(.*)\|$/gm)) {
      fields.set(name, value.trim());
    }
    sections.set(heading, fields);
  }
  return sections;
}

export interface Release {
  tag: string;
  version: string;
  /** Digest of the content of the package that would be published. */
  digest: string;
  /** Text of `docs/smoke-results/<version>.md`, if there is one. */
  smoke: string | undefined;
  progress: Progress;
  /** Every criterion of the stage files. */
  criteria: Iterable<string>;
  tests: TestSummary;
}

/** Everything that speaks against publishing. */
export function problemsOf(release: Release): string[] {
  const { tag, version, digest, smoke, progress, tests } = release;
  const problems: string[] = [];
  if (tag !== `v${version}`) problems.push(`the tag ${tag} does not belong to version ${version}`);

  if (smoke === undefined) problems.push(`docs/smoke-results/${version}.md is missing`);
  const sections = parseSmoke(smoke ?? "");
  for (const [name, wanted] of Object.entries(SMOKE_RUNS)) {
    const fields = sections.get(name);
    const say = (what: string) => problems.push(`smoke run on ${name}: ${what}`);
    if (fields?.get("status") !== "pass") {
      say(fields?.get("status") ?? "not recorded");
      continue;
    }
    const empty = SMOKE_FIELDS.filter((field) => !fields.get(field));
    if (empty.length > 0) say(`no value for ${empty.join(", ")}`);
    if (!/^\d{4}-\d\d-\d\d$/.test(fields.get("date") ?? "")) say("the date is not like 2026-12-31");
    for (const [field, pattern] of Object.entries(wanted)) {
      const value = fields.get(field) ?? "";
      if (!pattern.test(value)) say(`${field} is "${value}", which is another environment`);
    }
    if (fields.get("tarball") !== digest) say("it was done with another package");
  }

  if (progress.stages.size === 0) problems.push("PROGRESS.md has no stages");
  for (const [stage, status] of progress.stages) {
    if (status !== "done") problems.push(`stage ${stage} is ${status}`);
  }
  for (const id of release.criteria) {
    if (!progress.ticked.has(id)) problems.push(`${id} is open in PROGRESS.md`);
    if (id !== SMOKE_CRITERION && !tests.passed.has(id)) {
      problems.push(`${id} has no test that passed`);
    }
  }
  for (const name of tests.failed) problems.push(`failed: ${name}`);
  for (const name of tests.notRun) problems.push(`never carried out: ${name}`);
  return problems;
}

function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      tag: { type: "string" },
      package: { type: "string" },
      reports: { type: "string" },
    },
  });
  if (!values.tag || !values.package || !values.reports) {
    throw new Error("--tag, --package and --reports are required");
  }
  const { version } = JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")) as {
    version: string;
  };
  const reports = readdirSync(values.reports, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(values.reports!, name), "utf8")) as Report);
  const problems = problemsOf({
    tag: values.tag,
    version,
    digest: await packageDigest(values.package),
    smoke: readIfExists(join(root, "docs/smoke-results", `${version}.md`)),
    progress: parseProgress(readFileSync(join(root, "PROGRESS.md"), "utf8")),
    criteria: definedCriteria(stageFiles()).keys(),
    tests: summarize(reports),
  });
  if (problems.length === 0) {
    console.log(`${values.tag} may be published.`);
    return;
  }
  console.error(`${values.tag} must not be published:`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
}

if (argv[1] === fileURLToPath(import.meta.url)) await main();

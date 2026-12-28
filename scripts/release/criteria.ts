/** What the stage files, PROGRESS.md and test reports say about acceptance criteria. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../../", import.meta.url));
const ID = /AC-\d\d\.\d+/g;

export const idsIn = (text: string): string[] => text.match(ID) ?? [];

/** Every criterion with the stage file that defines it. Fails when two share an ID. */
export function definedCriteria(
  files: Iterable<[name: string, text: string]>,
): Map<string, string> {
  const found = new Map<string, string>();
  for (const [name, text] of files) {
    for (const [, id = ""] of text.matchAll(/^- \*\*(AC-\d\d\.\d+)\*\*/gm)) {
      if (found.has(id)) throw new Error(`${id} is defined in ${found.get(id)} and in ${name}`);
      found.set(id, name);
    }
  }
  return found;
}

export function stageFiles(): [string, string][] {
  const dir = join(root, "stages");
  return readdirSync(dir).map((name) => [name, readFileSync(join(dir, name), "utf8")]);
}

export interface Progress {
  /** Status of each stage, by its number. */
  stages: Map<string, string>;
  /** Criteria with a tick. */
  ticked: Set<string>;
}

export function parseProgress(text: string): Progress {
  const stages = new Map<string, string>();
  for (const [, stage = "", status = ""] of text.matchAll(/^\| (\d\d) \|[^|]*\|([^|]*)\|/gm)) {
    stages.set(stage, status.trim());
  }
  const ticks = [...text.matchAll(/^- \[x\] (AC-.*?)(?: — |$)/gm)];
  return { stages, ticked: new Set(ticks.flatMap(([, ids]) => idsIn(ids!))) };
}

/** Part of the JSON that `vitest --reporter=json` writes. */
export interface Report {
  testResults: {
    name: string;
    assertionResults: { fullName: string; status: string }[];
  }[];
}

export interface TestSummary {
  /** Criteria named by a test that passed. */
  passed: Set<string>;
  failed: string[];
  /** Tests of a criterion that no run has carried out. */
  notRun: string[];
}

/** Combine runs, since some tests need another system: one that passed somewhere has passed. */
export function summarize(reports: Iterable<Report>): TestSummary {
  const status = new Map<string, Set<string>>();
  for (const { testResults } of reports) {
    for (const { name, assertionResults } of testResults) {
      const file = name.replaceAll("\\", "/").replace(/^.*?\/(?=(packages|tests|e2e)\/)/, "");
      for (const test of assertionResults) {
        // Skipped suites have the reason in their name.
        const key = `${file}: ${test.fullName.replace(/ \[[^\]]*\]/g, "")}`;
        status.set(key, (status.get(key) ?? new Set()).add(test.status));
      }
    }
  }
  const summary: TestSummary = { passed: new Set(), failed: [], notRun: [] };
  for (const [key, seen] of status) {
    if (seen.has("failed")) summary.failed.push(key);
    else if (seen.has("passed")) for (const id of idsIn(key)) summary.passed.add(id);
    else if (idsIn(key).length > 0) summary.notRun.push(key);
  }
  return summary;
}

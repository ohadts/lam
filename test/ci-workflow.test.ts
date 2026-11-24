import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  uses?: string;
  run?: string;
}
interface Job {
  "runs-on": string;
  strategy?: { matrix: { os: string[]; node: number[] } };
  steps: Step[];
}

const wf = parse(readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8")) as {
  on: unknown;
  jobs: Record<string, Job>;
};

// actionlint is not installed locally; CI runs it (job `actionlint`). Locally we validate shape.
it("AC-00.6: ci.yml is a structurally valid workflow", () => {
  expect(wf.on).toBeDefined();
  for (const [name, job] of Object.entries(wf.jobs)) {
    expect(job["runs-on"], name).toBeTypeOf("string");
    expect(job.steps.length, name).toBeGreaterThan(0);
    for (const s of job.steps) expect(Boolean(s.uses) !== Boolean(s.run), name).toBe(true);
  }
});

it("AC-00.6: test matrix covers 3 OSes x Node 20/22 and integration runs on ubuntu", () => {
  const m = wf.jobs.test?.strategy?.matrix;
  expect(m?.os).toEqual(["ubuntu-latest", "macos-latest", "windows-latest"]);
  expect(m?.node).toEqual([20, 22]);
  const runs = wf.jobs.test?.steps.map((s) => s.run).filter(Boolean);
  expect(runs).toEqual(
    expect.arrayContaining(["pnpm lint", "pnpm typecheck", "pnpm test:unit", "pnpm test:e2e"]),
  );
  expect(wf.jobs.integration?.["runs-on"]).toBe("ubuntu-latest");
  expect(wf.jobs.integration?.steps.map((s) => s.run)).toContain("pnpm test:integration");
});

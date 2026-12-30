import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NoOperationTraceWriter, parseWorkflow } from "@actions/workflow-parser";
import { execa } from "execa";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../..", import.meta.url));
const path = join(root, ".github/workflows/ci.yml");
const docsWorkflow = join(root, ".github/workflows/docs.yml");
const release = join(root, ".github/workflows/release.yml");
const template = join(root, "templates/registry/.github/workflows/assets.yml");

function workflowErrors(content: string): string[] {
  const { context } = parseWorkflow({ name: "ci.yml", content }, new NoOperationTraceWriter());
  return context.errors.getErrors().map((error) => error.message);
}

it("AC-00.6: ci.yml is valid against GitHub's workflow schema", () => {
  const content = readFileSync(path, "utf8");
  expect(workflowErrors(content)).toEqual([]);
  // Guard against a validator that accepts anything.
  expect(workflowErrors(content.replaceAll("runs-on:", "runs-onn:"))).not.toEqual([]);
});

it("AC-10.7: the workflow of the registry template is valid too", () => {
  const content = readFileSync(template, "utf8");
  expect(workflowErrors(content)).toEqual([]);
  expect(content).toContain("lamctl asset validate");
  expect(content).toContain("lamctl asset test");
});

it("AC-11.7: the workflow for the documentation is valid", () => {
  const content = readFileSync(docsWorkflow, "utf8");
  expect(workflowErrors(content)).toEqual([]);
  expect(content).toContain("pnpm docs:build");
});

it("AC-12.5: the release workflow is valid", () => {
  expect(workflowErrors(readFileSync(release, "utf8"))).toEqual([]);
});

it("AC-05.8: the integration job checks the images of the catalog", () => {
  const integration = readFileSync(path, "utf8").split(/^ {2}integration:$/m)[1];
  expect(integration).toContain("- run: pnpm catalog:check-images");
});

it("every action from outside is pinned to a commit and names its version (ADR-196)", () => {
  const setup = join(root, ".github/actions/setup/action.yml");
  for (const file of [path, docsWorkflow, release, setup]) {
    const used = [...readFileSync(file, "utf8").matchAll(/\buses: (.+)$/gm)].map(
      (match) => match[1]!,
    );
    const outside = used.filter((action) => !action.startsWith("./"));
    expect(outside, file).not.toEqual([]);
    for (const action of outside) {
      expect(action, file).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  }
});

it("AC-00.6, AC-10.7, AC-12.5: the workflows pass actionlint when it is installed", async ({
  skip,
}) => {
  const version = await execa("actionlint", ["-version"], { reject: false });
  if (version.failed) skip("actionlint is not installed; CI runs it");
  const result = await execa("actionlint", [path, docsWorkflow, release, template], {
    reject: false,
    all: true,
  });
  expect(result.all).toBe("");
});

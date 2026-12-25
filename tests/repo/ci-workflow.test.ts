import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NoOperationTraceWriter, parseWorkflow } from "@actions/workflow-parser";
import { execa } from "execa";
import { expect, it } from "vitest";

const path = fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url));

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

it("AC-05.8: the integration job checks the images of the catalog", () => {
  const integration = readFileSync(path, "utf8").split(/^ {2}integration:$/m)[1];
  expect(integration).toContain("- run: pnpm catalog:check-images");
});

it("AC-00.6: ci.yml passes actionlint when it is installed", async ({ skip }) => {
  const version = await execa("actionlint", ["-version"], { reject: false });
  if (version.failed) skip("actionlint is not installed; CI runs it");
  const result = await execa("actionlint", [path], { reject: false, all: true });
  expect(result.all).toBe("");
});

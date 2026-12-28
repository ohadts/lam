import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAssetManifest, parseProjectFile } from "../load.js";
import { checkProjectAssets } from "../project/check.js";
import type { ParameterDefinition } from "../schema/asset-manifest.js";
import { isSecretParameter, validateParameters } from "./parameters.js";

const text = readFileSync(
  new URL("../../fixtures/valid/asset/postgres.yaml", import.meta.url),
  "utf8",
);
const postgres = parseAssetManifest(text, "postgres.yaml").model!;
const { parameters } = postgres.spec;

describe("validateParameters", () => {
  it("applies defaults", () => {
    expect(validateParameters(parameters, { user: "app" })).toEqual({
      values: {
        version: "16",
        user: "app",
        password: "lam",
        databases: ["app"],
        extensions: [],
      },
      issues: [],
    });
  });

  it("AC-01.7: an unknown parameter gets a suggestion", () => {
    const { issues, values } = validateParameters(parameters, { pasword: "x" });
    expect(values).toBeUndefined();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: "LAM_E_PARAM_UNKNOWN",
      hint: "did you mean `password`?",
      path: ["pasword"],
    });
  });

  it("lists the valid names when nothing is similar", () => {
    const { issues } = validateParameters(parameters, { zzzzzz: 1 });
    expect(issues[0]?.hint).toBe(
      "valid parameters: version, user, password, databases, extensions",
    );
  });

  it("reports every problem with its location", () => {
    const { issues } = validateParameters(
      parameters,
      { version: 16, databases: ["ok", "not ok"], usr: "x" },
      ["assets", "db", "with"],
    );
    expect(issues.map(({ code, path }) => [code, path.slice(3)])).toEqual([
      ["LAM_E_PARAM_INVALID", ["version"]],
      ["LAM_E_PARAM_INVALID", ["databases", 1]],
      ["LAM_E_PARAM_UNKNOWN", ["usr"]],
    ]);
    expect(issues[0]?.hint).toBe("put the value in quotes");
  });

  it("handles nested definitions, several types, bounds and required values", () => {
    const topic: ParameterDefinition = {
      type: ["string", "object"],
      properties: {
        name: { type: "string", required: true },
        partitions: { type: "integer", minimum: 1, maximum: 9, default: 3 },
      },
    };
    const definitions: Record<string, ParameterDefinition> = {
      topics: { type: "array", items: topic, required: true },
      mode: { type: "string", enum: ["a", "b"] },
    };
    expect(validateParameters(definitions, { topics: ["x", { name: "y" }] }).values).toEqual({
      topics: ["x", { name: "y", partitions: 3 }],
    });
    const codes = (given: Record<string, unknown>) =>
      validateParameters(definitions, given).issues.map(({ code, path }) => [code, path]);
    expect(codes({})).toEqual([["LAM_E_PARAM_REQUIRED", ["topics"]]]);
    expect(codes({ topics: [{ partitions: 10 }], mode: "c" })).toEqual([
      ["LAM_E_PARAM_REQUIRED", ["topics", 0, "name"]],
      ["LAM_E_PARAM_INVALID", ["topics", 0, "partitions"]],
      ["LAM_E_PARAM_INVALID", ["mode"]],
    ]);
  });
});

it("knows which parameters are secret, including inside objects", () => {
  const definitions: Record<string, ParameterDefinition> = {
    user: {
      type: "object",
      properties: { name: { type: "string" }, key: { type: "string", secret: true } },
    },
    all: { type: "object", secret: true, properties: { x: { type: "string" } } },
  };
  expect(isSecretParameter(definitions, ["user"])).toBe(true);
  expect(isSecretParameter(definitions, ["user", "key"])).toBe(true);
  expect(isSecretParameter(definitions, ["user", "name"])).toBe(false);
  expect(isSecretParameter(definitions, ["all", "x"])).toBe(true);
});

it("AC-01.7, AC-01.11: checks instances against their manifests at the exact node", () => {
  const { doc, model, issues } = parseProjectFile(
    [
      "lamVersion: 1",
      "name: orders",
      "assets:",
      "  db:",
      "    use: postgres@16",
      "    with:",
      "      pasword: x",
      "      _requires: { storage: db2 }",
      "    ports:",
      "      postgress: 5432",
      "    seed:",
      "      sgl: ./seed",
      "  db2: { use: postgres }",
      "env:",
      "  vars:",
      '    A: "${assets.db.outputs.hots}"',
      '    B: "${assets.db.outputs.host}"',
    ].join("\n"),
  );
  expect(issues).toEqual([]);
  const manifests = new Map([["db", postgres]]);
  const located = checkProjectAssets(model!, manifests).map((issue) => doc.locate(issue));
  expect(located.map(({ line, col, code, hint }) => [line, col, code, hint])).toEqual([
    [7, 7, "LAM_E_PARAM_UNKNOWN", "did you mean `password`?"],
    [10, 7, "LAM_E_REFERENCE_UNKNOWN", "did you mean `postgres`?"],
    [12, 7, "LAM_E_REFERENCE_UNKNOWN", "did you mean `sql`?"],
    [8, 20, "LAM_E_REFERENCE_UNKNOWN", "there are no requirements here"],
    [16, 8, "LAM_E_REFERENCE_UNKNOWN", "did you mean `host`?"],
  ]);
});

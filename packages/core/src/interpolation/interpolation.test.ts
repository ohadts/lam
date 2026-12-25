import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LamError } from "../errors/lam-error.js";
import type { LamErrorCode } from "../errors/codes.js";
import { dataScope, evaluate, evaluateDeep } from "./evaluate.js";
import { evaluateOutputs } from "./outputs.js";
import { parseTemplate } from "./parser.js";
import { referencesIn } from "./references.js";

const scope = dataScope(
  {
    params: {
      databases: ["orders", "test"],
      name: "Orders",
      port: 5432,
      debug: false,
      zero: 0,
      nothing: null,
      nested: { "odd key": 1 },
      password: "s3cret/ü",
    },
    x: undefined,
  },
  (path) => path[1] === "password",
);

const run = (text: string): unknown => evaluate(text, scope).value;

function codeOf(action: () => unknown): LamErrorCode {
  try {
    action();
  } catch (error) {
    if (error instanceof LamError) return error.code;
    throw error;
  }
  throw new Error("expected an error");
}

describe("AC-01.5: interpolation", () => {
  it.each<[text: string, value: unknown]>([
    ["plain", "plain"],
    ["", ""],
    ["${params.databases[0]}", "orders"],
    ["${params.nested['odd key']}", 1],
    ['${x ?? "d"}', "d"],
    ["${params.nothing ?? params.name}", "Orders"],
    ["${ x ?? params.nothing ?? 7 }", 7],
    ["${params.zero ?? 5}", 0],
    ["${params.debug ?? true}", false],
    ['${x ?? "with } and \\" inside"}', 'with } and " inside'],
    ["${params.name | upper}", "ORDERS"],
    ["${params.name | lower | base64}", "b3JkZXJz"],
    ["${params.password | urlencode}", "s3cret%2F%C3%BC"],
    ["${params.databases | json}", '["orders","test"]'],
    ['${params.databases | join(";")}', "orders;test"],
    ["${params.databases | join}", "orders,test"],
    ['${x ?? "d" | upper}', "D"],
    ["$${literal}", "${literal}"],
    ["$5 and $ and $$", "$5 and $ and $$"],
    ["a$${b}${params.port}", "a${b}5432"],
  ])("%s", (text, value) => {
    expect(run(text)).toEqual(value);
  });

  it("keeps the type of a single expression and stringifies mixed text", () => {
    expect(run("${params.port}")).toBe(5432);
    expect(run("${params.databases}")).toEqual(["orders", "test"]);
    expect(run("p${params.port}")).toBe("p5432");
    expect(run("=${params.databases}")).toBe('=["orders","test"]');
    expect(run(" ${params.port}")).toBe(" 5432");
  });

  it.each<[text: string, code: LamErrorCode]>([
    ["${unknown.path}", "LAM_E_INTERPOLATION_UNKNOWN_ROOT"],
    ["${params.missing}", "LAM_E_INTERPOLATION_UNRESOLVED"],
    ["${params.databases[9]}", "LAM_E_INTERPOLATION_UNRESOLVED"],
    ["${params.nothing}", "LAM_E_INTERPOLATION_UNRESOLVED"],
    ["${params.constructor}", "LAM_E_INTERPOLATION_UNRESOLVED"],
    ["${params.__proto__.x}", "LAM_E_INTERPOLATION_UNRESOLVED"],
    ["${params.databases.length}", "LAM_E_INTERPOLATION_UNRESOLVED"],
    ["${params.name | shout}", "LAM_E_INTERPOLATION_FILTER"],
    ["${params.databases | upper}", "LAM_E_INTERPOLATION_FILTER"],
    ["${params.name | join}", "LAM_E_INTERPOLATION_FILTER"],
    ["${params.name | upper(1)}", "LAM_E_INTERPOLATION_FILTER"],
    ["${}", "LAM_E_INTERPOLATION_SYNTAX"],
    ["${params.name", "LAM_E_INTERPOLATION_SYNTAX"],
    ["${params.}", "LAM_E_INTERPOLATION_SYNTAX"],
    ["${params[x]}", "LAM_E_INTERPOLATION_SYNTAX"],
    ["${params.a + 1}", "LAM_E_INTERPOLATION_SYNTAX"],
    ["${#array}", "LAM_E_INTERPOLATION_SYNTAX"],
    ["${params.name()}", "LAM_E_INTERPOLATION_SYNTAX"],
    ["${params.a ?? }", "LAM_E_INTERPOLATION_SYNTAX"],
  ])("%s fails with %s", (text, code) => {
    expect(codeOf(() => run(text))).toBe(code);
  });

  it("detects a cycle across outputs and names it", () => {
    const outputs = { a: "${outputs.b}", b: "x${outputs.c}", c: "${outputs.a}" };
    expect(() => evaluateOutputs(outputs, scope)).toThrow("a → b → c → a");
    expect(codeOf(() => evaluateOutputs(outputs, scope))).toBe("LAM_E_INTERPOLATION_CYCLE");
  });
});

describe("outputs", () => {
  it("AC-01.15: evaluates outputs in dependency order and keeps their types", () => {
    const outputs = {
      url: "http://${outputs.host}:${outputs.port}",
      host: "127.0.0.1",
      port: "${params.port}",
      fixed: 42,
      enabled: true,
    };
    expect(evaluateOutputs(outputs, scope)).toEqual({
      url: { value: "http://127.0.0.1:5432", secret: false },
      host: { value: "127.0.0.1", secret: false },
      port: { value: 5432, secret: false },
      fixed: { value: 42, secret: false },
      enabled: { value: true, secret: false },
    });
  });

  it("carries secrecy through outputs, filters and text", () => {
    const result = evaluateOutputs(
      {
        password: "${params.password}",
        url: "pg://u:${outputs.password | urlencode}@h",
        marked: { value: "x", secret: true },
        derived: "${outputs.marked}",
        open: "${params.name}",
      },
      scope,
    );
    const secrets = Object.entries(result).flatMap(([name, { secret }]) => (secret ? [name] : []));
    expect(secrets).toEqual(["password", "url", "marked", "derived"]);
  });
});

it("evaluates nested structures", () => {
  expect(evaluateDeep({ a: ["${params.port}", 1], b: { c: "${params.password}" } }, scope)).toEqual(
    {
      value: { a: [5432, 1], b: { c: "s3cret/ü" } },
      secret: true,
    },
  );
});

it("lists references, including fallbacks, and ignores escapes", () => {
  expect(referencesIn("${a.b[0] ?? c.d} $${x.y} ${'literal'}")).toEqual([
    ["a", "b", 0],
    ["c", "d"],
  ]);
  expect(parseTemplate("$${x}")).toEqual(["${x}"]);
});

it("AC-01.6: the source runs no dynamic code", () => {
  const src = fileURLToPath(new URL("../", import.meta.url));
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
  );
  // Generators are code on purpose (specs/04 §5). Nothing else may run any.
  const allowed = files.findIndex((file) => /resolve.generator\.ts$/.test(file));
  expect(files.splice(allowed, 1)).toHaveLength(1);
  expect(files.some((file) => /interpolation.parser\.ts$/.test(file))).toBe(true);
  for (const file of files) {
    const text = readFileSync(`${src}/${file}`, "utf8");
    expect(text, file).not.toMatch(/\beval\s*\(|\bFunction\s*\(|["'](node:)?vm["']|\bimport\s*\(/);
  }
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { LamError } from "./errors/lam-error.js";
import { dataScope, evaluate } from "./interpolation/evaluate.js";
import { parseTemplate } from "./interpolation/parser.js";
import { parseAssetManifest, parseProjectFile } from "./load.js";
import { parseAssetRef } from "./refs/asset-ref.js";

/** Cases for each property. A failure prints its seed, which repeats it. */
const RUNS = { numRuns: 10_000 };
const TIMEOUT = 60_000;

/** The result, or undefined for a proper error. Everything else is a bug. */
function attempt<Result>(run: () => Result): Result | undefined {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof LamError)) throw error;
    expect(error.message).not.toBe("");
    expect(error.hint).not.toBe("");
    return undefined;
  }
}

const anyText = fc.string({ unit: "binary", maxLength: 80 });
/** Pieces of the language in any order, which get much further than random letters. */
const pieces = (...items: string[]) =>
  fc
    .array(fc.oneof({ weight: 8, arbitrary: fc.constantFrom(...items) }, anyText), {
      maxLength: 14,
    })
    .map((parts) => parts.join(""));
const expression = pieces(
  ...[
    "${",
    "}",
    "$${",
    "$",
    "params",
    "assets",
    "env",
    ".",
    "a",
    "db",
    "[",
    "]",
    "0",
    "-1",
    "9e99",
  ],
  ...[
    "|",
    "??",
    "upper",
    "json",
    "join",
    "(",
    ")",
    ",",
    '"',
    "'",
    '"x"',
    "\\",
    "true",
    "null",
    " ",
  ],
  ...["__proto__", "constructor", "\n", "{{", "}}", "é", "\u0000"],
);

const PROJECT_KEYS =
  "lamVersion name registries assets env profiles settings mockRecord use with ports";
const VALUES = ["1", "shop", "postgres@16", "./a.lam.yaml", "[db]", "{}", "null", "~", "yes", "-0"];
const yaml = (keys: string) =>
  pieces(
    ...keys.split(" ").map((key) => `${key}: `),
    ...VALUES,
    ...[
      "\n",
      "\n  ",
      "\n    ",
      "- ",
      "db: ",
      "{ ",
      " }",
      "[ ",
      " ]",
      ", ",
      "# x\n",
      "---\n",
      "...\n",
    ],
    ...[
      "&a ",
      "*a",
      "<<: ",
      "!!binary ",
      "!x ",
      "|\n",
      ">-\n",
      '"',
      "'",
      "\t",
      "\r\n",
      "? ",
      "%YAML 9\n",
    ],
    ...["__proto__: ", "${env.X}", "${", "\uFEFF", "\u0000"],
  );
/** Any structure, written as YAML. It passes the parser and reaches the checks behind it. */
const document = (keys: string) => {
  const names = fc.oneof(
    fc.constantFrom(...keys.split(" ")),
    fc.constantFrom("db", "__proto__", "", "1"),
  );
  const leaf = fc.oneof(
    fc.constantFrom(...VALUES, ...keys.split(" ")),
    fc.integer(),
    fc.double(),
    fc.boolean(),
    fc.constant(null),
    expression,
  );
  const { tree } = fc.letrec<{ tree: unknown }>((tie) => ({
    tree: fc.oneof(
      { maxDepth: 5, withCrossShrink: true },
      leaf,
      fc.dictionary(names, tie("tree"), { maxKeys: 5 }),
      fc.array(tie("tree"), { maxLength: 4 }),
    ),
  }));
  return fc.dictionary(names, tree, { maxKeys: 8 }).map((value) => JSON.stringify(value));
};

/** Every loader reports positions inside the file, and only gives a model without errors. */
function checkLoaded({ model, issues }: ReturnType<typeof parseProjectFile>): void {
  for (const { line, col, code } of issues) {
    expect(line).toBeGreaterThan(0);
    expect(col).toBeGreaterThan(0);
    expect(code).toMatch(/^LAM_E_/);
  }
  if (model === undefined) expect(issues.length).toBeGreaterThan(0);
}

describe("random input", () => {
  it("AC-12.1: expressions give a value or a LamError", { timeout: TIMEOUT }, () => {
    fc.assert(
      fc.property(fc.oneof(expression, anyText), (text) => {
        const parts = attempt(() => parseTemplate(text));
        if (!text.includes("${")) {
          expect(parts?.filter((part) => typeof part === "string").join("")).toBe(text);
        }
      }),
      RUNS,
    );
  });

  it("AC-12.1: evaluation never reaches what the scope does not have", { timeout: TIMEOUT }, () => {
    const data = { params: { a: "x", list: [1, { b: null }], deep: { a: { a: true } } } };
    const scope = dataScope(data);
    fc.assert(
      fc.property(expression, (text) => {
        const result = attempt(() => evaluate(text, scope));
        expect(typeof result?.value).not.toBe("function");
      }),
      RUNS,
    );
  });

  it("AC-12.1: lam.yaml gives a model or problems", { timeout: TIMEOUT }, () => {
    const text = fc.oneof(yaml(PROJECT_KEYS), document(PROJECT_KEYS), anyText);
    fc.assert(
      fc.property(text, (content) => {
        const loaded = attempt(() => parseProjectFile(content));
        if (loaded) checkLoaded(loaded);
      }),
      RUNS,
    );
    expect(({} as Record<string, unknown>).db).toBeUndefined();
  });

  it("AC-12.1: manifests give a model or problems", { timeout: TIMEOUT }, () => {
    const keys =
      "apiVersion kind metadata spec parameters services image env ports files template readiness outputs hooks data seed main type default";
    fc.assert(
      fc.property(fc.oneof(yaml(keys), document(keys)), (content) => {
        const loaded = attempt(() => parseAssetManifest(content, "x.lam.yaml"));
        if (loaded) checkLoaded(loaded as never);
      }),
      RUNS,
    );
  });

  it("AC-12.1: references are understood or refused", { timeout: TIMEOUT }, () => {
    const parts = [
      "git+",
      "https://",
      "ssh://",
      "npm:",
      "@",
      "#",
      "/",
      "..",
      "./",
      "a",
      "16",
      "^1",
      ":",
    ];
    fc.assert(
      fc.property(fc.oneof(pieces(...parts), anyText), (text) => {
        attempt(() => parseAssetRef(text));
      }),
      RUNS,
    );
  });
});

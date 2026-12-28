import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "./errors/codes.js";
import { LamError } from "./errors/lam-error.js";
import { renderErrorDocs } from "./errors/render-docs.js";
import { issuesToError } from "./issues.js";
import { loadProjectFile, parseAssetManifest, parseProjectFile } from "./load.js";
import { migrate } from "./migrate/migrate.js";
import { parseDuration } from "./schema/common.js";
import { renderJsonSchemas } from "./schema/json-schema.js";
import { closest } from "./util/suggest.js";
import { YamlFile } from "./yaml/yaml-file.js";

const file = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

it("AC-01.8: the committed JSON Schemas match the generated ones (pnpm generate)", () => {
  const generated = renderJsonSchemas();
  expect(readdirSync(new URL("../schema/", import.meta.url)).sort()).toEqual(
    Object.keys(generated).sort(),
  );
  for (const [name, content] of Object.entries(generated)) {
    expect(file(`schema/${name}`), name).toBe(content);
  }
});

it("AC-01.9: docs/errors.md lists every code (pnpm generate)", () => {
  const docs = file("../../docs/errors.md");
  for (const code of Object.keys(ERROR_CODES)) expect(docs).toContain(`\`${code}\``);
  expect(docs).toBe(renderErrorDocs());
});

it("every error code named in the specs is in the catalogue", () => {
  for (const spec of readdirSync(new URL("../../../specs/", import.meta.url))) {
    for (const [code] of file(`../../specs/${spec}`).matchAll(/LAM_E_[A-Z_]*[A-Z]/g)) {
      expect(Object.keys(ERROR_CODES), spec).toContain(code);
    }
  }
});

describe("loading lam.yaml", () => {
  const broken = [
    "lamVersion: 1",
    "name: orders",
    "assets:",
    "  db:",
    "    use: Postgres",
    "    enabled: 1",
    "profiles:",
    "  dev: [nope]",
  ].join("\n");

  it("AC-01.2: three independent errors give three issues with the right lines", () => {
    const { issues, model } = parseProjectFile(broken);
    expect(model).toBeUndefined();
    expect(issues.map(({ file: name, line, col }) => [name, line, col])).toEqual([
      ["lam.yaml", 5, 10],
      ["lam.yaml", 6, 14],
      ["lam.yaml", 8, 9],
    ]);
    const error = issuesToError(issues, "lam.yaml");
    expect(error).toMatchObject({ code: "LAM_E_VALIDATION", exitCode: 3 });
    expect(error.message).toContain("lam.yaml:8:9: LAM_E_REFERENCE_UNKNOWN");
  });

  it("AC-01.10: a CRLF file gives the same model as an LF one", () => {
    const text = file("../../examples/lam.yaml");
    const crlf = parseProjectFile(text.replaceAll("\n", "\r\n"));
    expect(crlf.issues).toEqual([]);
    expect(crlf.model).toEqual(parseProjectFile(text).model);
  });

  it.each(["", "# only a comment\n", "[]", "text"])("reports a file that is just %j", (text) => {
    expect(parseProjectFile(text).issues).toMatchObject([{ code: "LAM_E_SCHEMA_INVALID" }]);
  });

  it("rejects aliases that expand without bound", () => {
    const lines = ["a: &a [x, x, x, x, x, x, x, x, x]"];
    for (let level = 1; level < 9; level++) {
      const previous = `*${String.fromCharCode(96 + level)}`;
      const name = String.fromCharCode(97 + level);
      lines.push(`${name}: &${name} [${Array(9).fill(previous).join(", ")}]`);
    }
    expect(parseProjectFile(lines.join("\n")).issues[0]?.code).toBe("LAM_E_YAML_SYNTAX");
  });

  it.each([
    ["&a \n    apiVersion: *a", 2, 17],
    ["name: shop\nassets: &a\n  db: { with: { x: [*a] } }", 3, 21],
    ["name: &a [ *a ]", 1, 12],
    // The second anchor of that name is the one the alias means.
    ["name: &a 1\nassets: &a { db: *a }", 2, 18],
  ])("rejects a value that contains itself: %j", (text, line, col) => {
    for (const { model, issues } of [parseProjectFile(text), parseAssetManifest(text, "x")]) {
      expect(model).toBeUndefined();
      expect(issues).toMatchObject([{ code: "LAM_E_YAML_SYNTAX", line, col }]);
      expect(issues[0]?.message).toContain("*a stands inside &a");
    }
    expect(() => new YamlFile("x", text).toData()).toThrow("would contain itself");
  });

  it("accepts aliases of finished values, also when their anchor's name is used again", () => {
    const text = "a: &a { k: 1 }\nb: { x: *a, y: *a }\nc: &c { d: &c 2, e: *c }\n";
    const doc = new YamlFile("x", text);
    expect(doc.syntaxIssues()).toEqual([]);
    expect(doc.toData()).toEqual({
      a: { k: 1 },
      b: { x: { k: 1 }, y: { k: 1 } },
      c: { d: 2, e: 2 },
    });
  });

  it("reads from disk and reports a missing file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lam-core-"));
    try {
      const path = join(dir, "lam.yaml");
      await expect(loadProjectFile(path)).rejects.toMatchObject({
        code: "LAM_E_PROJECT_NOT_FOUND",
      });
      writeFileSync(path, "lamVersion: 1\nname: x\n");
      expect((await loadProjectFile(path)).model?.name).toBe("x");
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

it("AC-01.12: an untagged image is a warning once the manifest opts in", () => {
  const { issues, model } = parseAssetManifest(
    [
      "apiVersion: lam.dev/v1",
      "kind: Asset",
      "metadata: { name: x, version: 1.0.0 }",
      "spec: { services: { main: { image: nginx, allowLatest: true } } }",
    ].join("\n"),
    "x.lam.yaml",
  );
  expect(issues).toMatchObject([{ code: "LAM_E_IMAGE_UNTAGGED", severity: "warning", line: 4 }]);
  expect(model).toBeDefined();
});

it("AC-01.14: parsing a manifest never loads its generator", () => {
  const dir = mkdtempSync(join(tmpdir(), "lam-core-"));
  const marker = join(dir, "ran");
  try {
    writeFileSync(
      join(dir, "generator.mjs"),
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "");`,
    );
    const text = file("fixtures/valid/asset/emulator.yaml");
    expect(parseAssetManifest(text, join(dir, "x.lam.yaml")).model?.spec.generator).toBe(
      "./generator.mjs",
    );
    expect(readdirSync(dir)).toEqual(["generator.mjs"]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it("AC-01.15: aliases, source paths, escapes and output types come through unchanged", () => {
  const text = file("fixtures/valid/asset/emulator.yaml");
  const spec = parseAssetManifest(text, "x.lam.yaml").model!.spec;
  expect(spec.requires.map((requirement) => requirement.as)).toEqual(["storage", "identity"]);
  expect(spec.services.main?.files[0]?.source).toBe("./config");
  expect(spec.services.main?.files[1]?.template).toContain("\\{{request.pathSegments.[1]}}");
  expect(spec.services.main?.files[1]?.template).toContain("$${kept}");
  expect(spec.outputs).toMatchObject({ fixed: 42, enabled: true, key: { secret: true } });
});

it("migrates version 1 to itself and rejects others with an upgrade hint", () => {
  const data = { lamVersion: 1 };
  expect(migrate("project", 1, data)).toBe(data);
  expect(() => migrate("project", 2, data)).toThrow(LamError);
  const { issues } = parseAssetManifest("apiVersion: lam.dev/v2", "x.lam.yaml");
  expect(issues[0]?.hint).toContain("upgrade lamctl");
});

it("parses durations", () => {
  expect(["500ms", "3s", "2m", "1h"].map(parseDuration)).toEqual([500, 3000, 120_000, 3_600_000]);
  expect(() => parseDuration("3 s")).toThrow(LamError);
});

it("suggests names within two edits only", () => {
  expect(closest("pasword", ["user", "password"])).toBe("password");
  expect(closest("xy", ["ab"])).toBeUndefined();
  expect(closest("database", ["dbs"])).toBeUndefined();
});

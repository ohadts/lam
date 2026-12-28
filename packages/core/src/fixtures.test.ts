import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "./errors/codes.js";
import {
  type LoadedFile,
  loadAssetManifest,
  loadProjectFile,
  parseAssetManifest,
  parseMachineFile,
  parseProjectFile,
} from "./load.js";
import type { FileKind } from "./migrate/migrate.js";

const root = new URL("../fixtures/", import.meta.url);

type MachineKind = Exclude<FileKind, "project" | "asset">;

function parse(group: string, name: string, text: string): LoadedFile<unknown> {
  if (group === "project") return parseProjectFile(text, name);
  if (group === "asset") return parseAssetManifest(text, name);
  return parseMachineFile(name.replace(".yaml", "") as MachineKind, text, name);
}

function fixtures(kind: "valid" | "invalid"): [group: string, name: string][] {
  return ["project", "asset", "machine"].flatMap((group) =>
    readdirSync(new URL(`${kind}/${group}/`, root)).map((name): [string, string] => [group, name]),
  );
}

const read = (path: string): string => readFileSync(new URL(path, root), "utf8");

/** Fixtures name the errors they expect in a comment: `# !! LAM_E_X LAM_E_Y`. */
function expectedErrors(text: string): string[] {
  return text.split(/\r?\n/).flatMap((line, index) => {
    const codes = /# !! (.+)$/.exec(line)?.[1]?.split(" ") ?? [];
    return codes.map((code) => `${index + 1} ${code}`);
  });
}

const found = ({ issues }: LoadedFile<unknown>): string[] =>
  issues.map((issue) => `${issue.line} ${issue.code}`).sort();

describe("AC-01.13, AC-01.15: valid fixtures", () => {
  it.each(fixtures("valid"))("%s/%s has no issues and survives a round trip", (group, name) => {
    const first = parse(group, name, read(`valid/${group}/${name}`));
    expect(first.issues).toEqual([]);
    expect(first.model).toBeDefined();
    const second = parse(group, name, stringify(first.model));
    expect(second.issues).toEqual([]);
    expect(second.model).toEqual(first.model);
  });
});

describe("AC-01.11, AC-01.12, AC-01.13, AC-01.14: invalid fixtures", () => {
  it.each(fixtures("invalid"))(
    "%s/%s reports every marked line and nothing else",
    (group, name) => {
      const text = read(`invalid/${group}/${name}`);
      const expected = expectedErrors(text);
      expect(expected.length).toBeGreaterThan(0);
      for (const line of expected) expect(Object.keys(ERROR_CODES)).toContain(line.split(" ")[1]);
      const result = parse(group, name, text);
      expect(found(result)).toEqual(expected.sort());
      expect(result.model).toBeUndefined();
    },
  );

  it.each(fixtures("invalid"))("AC-01.10: %s/%s gives the same result with CRLF", (group, name) => {
    const text = read(`invalid/${group}/${name}`);
    const lf = parse(group, name, text);
    const crlf = parse(group, name, text.replaceAll("\n", "\r\n"));
    expect(crlf.issues).toEqual(lf.issues);
  });
});

describe("example project", () => {
  const examples = new URL("../../../examples/", import.meta.url);

  it("AC-01.1: examples/lam.yaml parses into 6 instances without issues", async () => {
    const { model, issues } = await loadProjectFile(fileURLToPath(new URL("lam.yaml", examples)));
    expect(issues).toEqual([]);
    expect(Object.keys(model?.assets ?? {})).toEqual([
      "db",
      "cache",
      "bus",
      "storage",
      "payments-api",
      "legacy-crm",
    ]);
  });

  it("the example manifest is valid and keeps its escaped WireMock expression", async () => {
    const path = fileURLToPath(new URL("lam/assets/legacy-crm.lam.yaml", examples));
    const { model, issues } = await loadAssetManifest(path);
    expect(issues).toEqual([]);
    expect(model?.spec.services.main?.files[0]?.template).toContain(
      "\\{{request.pathSegments.[1]}}",
    );
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseProjectFile } from "../load.js";
import { type EditOperation, editProjectFile, setValue } from "./edit.js";
import { YamlFile } from "../yaml/yaml-file.js";

const edit = (text: string, ...operations: EditOperation[]): string =>
  editProjectFile(new YamlFile("lam.yaml", text), operations).text;

/** Lines the edit removed and added. Everything else must be untouched and in order. */
function difference(before: string, after: string): { removed: string[]; added: string[] } {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  return { removed: a.slice(start, a.length - end), added: b.slice(start, b.length - end) };
}

const MESSY = `# Header comment
lamVersion:   1      # aligned
name: "orders"

assets:   # the assets
  # the database
  db:
    use:   postgres@16     # pinned
    with: { user: app,   password: 'x' }  # flow
    ports:
      postgres: 5432   # host port
    # end of db

  cache:
    use: redis@7
    # end of cache

# about env
env:
  vars: {}
`;

const add: EditOperation = {
  op: "add-instance",
  name: "mail",
  spec: { use: "mailpit", with: { users: ["a", "b"] } },
};

describe("AC-01.3: adding an instance", () => {
  it("changes nothing but the new lines", () => {
    const after = edit(MESSY, add);
    expect(difference(MESSY, after)).toEqual({
      removed: [],
      // The separating blank line is new too, wherever the comparison puts it.
      added: ["  mail:", "    use: mailpit", "    with:", "      users: [a, b]", ""],
    });
    expect(after.indexOf("  mail:")).toBeGreaterThan(after.indexOf("# end of cache"));
    expect(after.indexOf("  mail:")).toBeLessThan(after.indexOf("# about env"));
  });

  it("keeps the example project byte for byte", () => {
    const text = readFileSync(new URL("../../../../examples/lam.yaml", import.meta.url), "utf8");
    const after = edit(text, add);
    expect(difference(text, after).removed).toEqual([]);
    expect(parseProjectFile(after).issues).toEqual([]);
  });

  it("keeps CRLF line endings", () => {
    const after = edit(MESSY.replaceAll("\n", "\r\n"), add);
    expect(after).toBe(edit(MESSY, add).replaceAll("\n", "\r\n"));
  });

  it.each([
    ["no trailing newline", "assets:\n  a:\n    use: x", "assets:\n  a:\n    use: x\n  mail:"],
    ["empty map", "assets: {} # none\nname: x\n", "assets: # none\n  mail:\n"],
    ["empty value", "assets:\n  # add here\n\nname: x\n", "assets:\n  # add here\n  mail:\n"],
    ["missing key", "name: x\n", "name: x\nassets:\n  mail:\n"],
    ["wide indent", "assets:\n    a:\n        use: x\n", "    mail:\n        use: mailpit\n"],
    ["flow map", "assets: { a: { use: x } }\n", "assets: { a: { use: x }, mail: {"],
    ["trailing comma", "assets: { a: { use: x }, }\n", "mail"],
    ["empty file", "", "mail:"],
  ])("handles %s", (_, before, expected) => {
    expect(edit(before, add)).toContain(expected);
  });

  it("refuses an existing name", () => {
    expect(() => edit(MESSY, { ...add, name: "db" })).toThrow("already exists");
  });
});

describe("setting values", () => {
  it.each<[EditOperation, string[], string[]]>([
    [
      { op: "set-port", instance: "db", port: "postgres", hostPort: 5433 },
      ["      postgres: 5432   # host port"],
      ["      postgres: 5433   # host port"],
    ],
    [
      { op: "set-param", instance: "db", param: "password", value: "it's: #1" },
      ["    with: { user: app,   password: 'x' }  # flow"],
      [`    with: { user: app,   password: "it's: #1" }  # flow`],
    ],
    [
      { op: "set-param", instance: "db", param: "databases", value: ["a", "b"] },
      ["    with: { user: app,   password: 'x' }  # flow"],
      ["    with: { user: app,   password: 'x', databases: [a, b] }  # flow"],
    ],
    [
      { op: "set-param", instance: "cache", param: "version", value: "7" },
      [],
      ["    with:", '      version: "7"'],
    ],
  ])("%j", (operation, removed, added) => {
    expect(difference(MESSY, edit(MESSY, operation))).toEqual({ removed, added });
  });

  it("replaces a block list and keeps its neighbours", () => {
    const before =
      "assets:\n  db:\n    with:\n      dbs:\n        - a\n        - b\n      user: x # c\n";
    const operation = { op: "set-param", instance: "db", param: "dbs", value: ["z"] } as const;
    expect(edit(before, operation)).toBe(
      "assets:\n  db:\n    with:\n      dbs: [z]\n      user: x # c\n",
    );
  });

  it("replaces block scalars and does not touch aliased instances", () => {
    const scalar = "a:\n  t: |\n    one\n    two\nb: 1\n";
    expect(setValue(new YamlFile("x", scalar), ["a", "t"], "x").text).toBe("a:\n  t: x\nb: 1\n");
    const aliased = "assets:\n  a: &a\n    use: x\n  b: *a\n";
    const operation = { op: "set-port", instance: "b", port: "p", hostPort: 1 } as const;
    expect(() => edit(aliased, operation)).toThrow("cannot change assets.b.ports.p");
  });

  it("rejects an unknown instance", () => {
    expect(() => edit(MESSY, { op: "set-port", instance: "x", port: "p", hostPort: 1 })).toThrow(
      "no instance named `x`",
    );
  });
});

describe("removing an instance", () => {
  it("removes its lines and keeps the rest", () => {
    const after = edit(MESSY, { op: "remove-instance", name: "cache" });
    expect(difference(MESSY, after)).toEqual({
      removed: ["  cache:", "    use: redis@7", "    # end of cache", ""],
      added: [],
    });
    expect(edit(MESSY, { op: "remove-instance", name: "db" })).toContain(
      "assets:   # the assets\n  # the database\n  cache:\n",
    );
  });

  it("removes it from profiles, include and prefix", () => {
    const before = `assets:
  a: { use: x }
  # b is special
  b: { use: x }
env:
  include: [a, b]
  prefix: { b: B_ }
profiles:
  one: [b]
  two:
    - b
    - a # keep
`;
    expect(edit(before, { op: "remove-instance", name: "b" })).toBe(`assets:
  a: { use: x }
env:
  include: [a]
  prefix: {}
profiles:
  one: []
  two:
    - a # keep
`);
  });

  it("leaves an empty map after the last one", () => {
    const before = "assets:\n  a:\n    use: x\nname: y\n";
    expect(edit(before, { op: "remove-instance", name: "a" })).toBe("assets: {}\nname: y\n");
  });
});

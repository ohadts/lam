import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import {
  type Command,
  ERROR_CODES,
  NPM_PACKAGE,
  catalogAssets,
  documentedCommands,
  renderDocs,
} from "../../packages/cli/scripts/render-docs.js";
import { SCHEMA_COMMENT } from "../../packages/cli/src/commands/asset.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const docs = join(root, "docs");
const read = (path: string): string => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const pages = readdirSync(docs, { recursive: true, encoding: "utf8" })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => path.endsWith(".md") && !path.startsWith("."));
const commands = documentedCommands();
const program = ((command: Command): Command => {
  let top = command;
  while (top.parent) top = top.parent;
  return top;
})(commands[0]!.command);

/** Command lines in code blocks and in inline code. */
function commandLines(text: string): string[] {
  const blocks = [...text.matchAll(/^```(\w*)[^\n]*\n(.*?)^```/gms)]
    .filter(([, language]) => /^(bash|sh|powershell|bat|text|)$/.test(language!))
    .flatMap(([, , block]) => block!.split("\n"));
  const inline = [...text.replace(/^```.*?^```/gms, "").matchAll(/`([^`\n]+)`/g)].map(
    ([, code]) => code!,
  );
  return [...blocks, ...inline].flatMap((line) => {
    // Also inside $(…), and before a pipe or a comment.
    const [, call] =
      /(?:^|\$\(|["'] ?)\s*(lamctl(?: [^|>#)&;]*)?)(?:$|[|>#)&;'"])/.exec(line.trim()) ?? [];
    return call === undefined || /^lamctl [A-Z]/.test(call) ? [] : [call.trim()];
  });
}

/** What is wrong with a command line, or undefined. */
function mistake(line: string): string | undefined {
  const [, ...words] = line.split(/\s+/);
  let command = program;
  let isValue = false;
  for (const raw of words) {
    const word = raw.replace(/^[[(]+|[\]),.:]+$/g, "");
    // Placeholders, and several commands at once such as `new/validate`.
    if (word === "--" || /^…|\//.test(word) || raw.startsWith("[global")) return undefined;
    if (word.startsWith("-")) {
      const parents: Command[] = [];
      for (let item: Command | null = command; item; item = item.parent) parents.push(item);
      const [name] = word.split("=");
      const option = [...parents, program]
        .flatMap(({ options }) => options)
        .find(({ long, short }) => long === name || short === name);
      if (!option && !["--help", "-h"].includes(name!)) return `no option ${name} in: ${line}`;
      const value = word.split("=")[1] ?? words[words.indexOf(raw) + 1];
      if (
        option?.argChoices &&
        !/^[<[]/.test(value ?? "<") &&
        !option.argChoices.includes(value!)
      ) {
        return `${name} cannot be ${value} in: ${line}`;
      }
      isValue = option !== undefined && (option.required || option.optional) && !word.includes("=");
      continue;
    }
    if (isValue) {
      isValue = false;
      continue;
    }
    if (command.commands.length === 0) continue;
    const next = command.commands.find(
      (item) => item.name() === word || item.aliases().includes(word),
    );
    if (next) command = next;
    else if (/^[a-z]/.test(word) && word !== "help") return `no command ${word} in: ${line}`;
    else return undefined;
  }
  return undefined;
}

describe("documentation", () => {
  it("AC-11.7, AC-11.12: the generated pages are up to date (pnpm generate)", () => {
    const generated = renderDocs();
    for (const [path, content] of Object.entries(generated)) {
      expect(read(join(docs, path)), path).toBe(content);
    }
    const found = pages.filter((path) => /^(assets|reference)\//.test(path));
    expect(found.sort()).toEqual(Object.keys(generated).sort());
  });

  it("AC-11.7: every command, error code and asset has a page", () => {
    const explained = read(join(docs, "cli.md"));
    for (const { name, command } of commands) {
      const [parent = "", child] = name.split(" ");
      // `registry` and `cache` describe their commands together.
      const heading = explained
        .split("\n")
        .some(
          (line) =>
            /^### .*`lamctl /.test(line) &&
            new RegExp(`\`lamctl ${parent}\\b`).test(line) &&
            (child === undefined || new RegExp(`\\b${child}\\b`).test(line)),
        );
      expect(heading, `docs/cli.md has no heading for lamctl ${name}`).toBe(true);
      for (const { long, hidden } of command.options) {
        if (hidden || !long) continue;
        expect(explained, `docs/cli.md does not explain ${long} of lamctl ${name}`).toContain(long);
      }
    }
    const errors = read(join(docs, "errors.md"));
    for (const code of Object.keys(ERROR_CODES)) expect(errors).toContain(`| \`${code}\` |`);
    expect(catalogAssets().length).toBeGreaterThan(10);
    for (const name of catalogAssets()) expect(pages).toContain(`assets/${name}.md`);
  });

  it("AC-11.12: the pages only name commands and flags that exist", () => {
    // Guard against a check that finds nothing.
    expect(mistake("lamctl instal x")).toContain("no command instal");
    expect(mistake("lamctl up --force")).toContain("no option --force");
    expect(mistake("lamctl -C dir registry add x --global")).toBeUndefined();
    let checked = 0;
    const mistakes: string[] = [];
    const others = ["README.md", "examples/README.md", "templates/registry/README.md"];
    for (const path of [...pages.map((page) => `docs/${page}`), ...others]) {
      for (const line of commandLines(read(join(root, path)))) {
        checked++;
        const problem = mistake(line);
        if (problem !== undefined) mistakes.push(`${path}: ${problem}`);
      }
    }
    expect(mistakes).toEqual([]);
    expect(checked).toBeGreaterThan(200);
  });

  it("the links between pages and into the repository lead somewhere", () => {
    const broken = pages.flatMap((page) =>
      [...read(join(docs, page)).matchAll(/\]\((?!https?:|#)([^)#\s]+)(#[^)]*)?\)/g)]
        .filter(([, target]) => !existsSync(join(docs, page, "..", target!)))
        .map(([, target]) => `${page}: ${target}`),
    );
    expect(broken).toEqual([]);
  });

  it("the start page names existing commands, assets and pages", () => {
    const html = read(join(docs, "public/index.html"));
    const code = [...html.matchAll(/<(code|pre)\b[^>]*>(.*?)<\/\1>/gs)]
      .flatMap(([, , text]) => text!.replace(/<[^>]*>/g, "").split("\n"))
      .map((line) => line.replace(/^\s*% /, ""))
      .flatMap((line) => commandLines(`\`${line.trim()}\``));
    expect(code.length).toBeGreaterThan(15);
    expect(code.map(mistake).filter((problem) => problem !== undefined)).toEqual([]);

    const links = [...html.matchAll(/href="\.\/([^"#]+)"/g)].map(([, link]) => link!);
    // The documentation begins at /docs, which is README.md.
    const missing = links.filter((link) => link !== "docs" && !pages.includes(`${link}.md`));
    expect(missing).toEqual([]);
    for (const name of catalogAssets()) expect(links).toContain(`assets/${name}`);
    expect(html).toContain(`${catalogAssets().length} assets`);
  });

  it("AC-11.12: Windows and POSIX shells both have instructions", () => {
    for (const page of ["getting-started.md", "windows.md"]) {
      const text = read(join(docs, page));
      expect(text).toContain("```powershell");
      expect(text).toContain("```bash");
    }
    expect(read(join(docs, "windows.md"))).toContain("```bat");
  });

  it("AC-11.12: schema addresses use the npm package, and the schemas exist", () => {
    const [, path] = /unpkg\.com\/([\w-]+)@1\/schema\/asset\.v1\.json$/.exec(SCHEMA_COMMENT) ?? [];
    expect(path).toBe(NPM_PACKAGE);
    for (const file of ["asset.v1.json", "project.v1.json"]) {
      expect(existsSync(join(root, "packages/core/schema", file))).toBe(true);
    }
  });

  it("AC-11.12: every field of lam.yaml and of manifests is explained", () => {
    for (const page of ["lam-yaml.md", "asset-manifest.md"]) {
      expect(read(join(docs, "reference", page))).not.toMatch(/\| {2}\|$/m);
    }
  });

  it("AC-11.7: the site builds, without dead links", async () => {
    const vitepress = join(root, "node_modules/vitepress/bin/vitepress.js");
    const result = await execa(process.execPath, [vitepress, "build", "docs"], {
      cwd: root,
      reject: false,
      all: true,
    });
    expect(result.exitCode, result.all).toBe(0);
    expect(existsSync(join(docs, ".vitepress/dist/index.html"))).toBe(true);
  });
});

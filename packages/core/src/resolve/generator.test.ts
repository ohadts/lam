import { performance } from "node:perf_hooks";
import vm from "node:vm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MemoryTree, loadAsset, runGenerator } from "../index.js";

const CONTEXT = {
  params: { a: 1 },
  instance: { name: "db" },
  project: { name: "shop" },
  ports: { sql: 5432 },
};

async function run(source: string) {
  const manifest = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: gen, version: 1.0.0 }
spec: { services: { main: { image: "example/gen:1" } }, generator: ./generator.mjs }
`;
  const files = new Map([
    ["asset.lam.yaml", Buffer.from(manifest)],
    ["generator.mjs", Buffer.from(source)],
  ]);
  const asset = await loadAsset(new MemoryTree(files), "asset.lam.yaml", {
    source: "file",
    label: "gen",
  });
  return runGenerator(asset, CONTEXT);
}

const returning = (expression: string) =>
  `export default (ctx) => ({ files: [{ path: "out.txt", content: String(${expression}) }] });`;

describe("AC-05.6: endless generators", () => {
  it.each([
    ["in the function", "export default function generate() { for (;;) {} }"],
    ["while loading", "for (;;) {}\nexport default () => ({ files: [] });"],
    ["while the result is read", "export default () => ({ toJSON() { for (;;) {} } });"],
  ])("are stopped %s", { timeout: 30_000 }, async (_, source) => {
    const started = performance.now();
    await expect(run(source)).rejects.toMatchObject({ code: "LAM_E_GENERATOR_TIMEOUT" });
    // Usually 0.4 s, but a busy computer takes longer to give it that much processor time.
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  it("are not blamed when a busy computer lets them wait", async () => {
    const late = Object.assign(new Error("late"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" });
    const spy = vi.spyOn(vm.Script.prototype, "runInContext");
    onTestFinished(() => spy.mockRestore());
    // More often than a generator that did run may try.
    for (let time = 0; time < 5; time++) {
      spy.mockImplementationOnce(() => {
        throw late;
      });
    }
    expect((await run(returning('"fine"'))).files[0]!.content).toBe("fine");
    expect(spy.mock.results.map(({ type }) => type).slice(0, 6)).toEqual([
      ...Array<string>(5).fill("throw"),
      "return",
    ]);
    // Only the generator itself has a limit, not the preparation. It has doubled five times.
    const limits = spy.mock.calls.map(([, options]) => (options as { timeout?: number })?.timeout);
    expect(limits.find((limit) => limit !== undefined)).toBe(3_200);
  });

  it("are refused in the end when they never get their turn", async () => {
    const late = Object.assign(new Error("late"), { code: "ERR_SCRIPT_EXECUTION_TIMEOUT" });
    const spy = vi.spyOn(vm.Script.prototype, "runInContext").mockImplementation(() => {
      throw late;
    });
    onTestFinished(() => spy.mockRestore());
    await expect(run(returning("1"))).rejects.toMatchObject({ code: "LAM_E_GENERATOR_TIMEOUT" });
    expect(spy.mock.calls.length).toBeLessThan(12);
  });
});

describe("generators", () => {
  it("get plain data and may use helpers", async () => {
    const source = `const text = (value) => JSON.stringify(value);
${returning("text(ctx)")}`;
    const { files, env } = await run(source);
    expect(JSON.parse(files[0]!.content)).toEqual(CONTEXT);
    expect(env).toEqual({});
  });

  it.each([
    "typeof process",
    "typeof require",
    "typeof fetch",
    "typeof console",
    "typeof setTimeout",
    "typeof Date",
    "typeof Promise",
    "typeof Math.random",
  ])("have no access: %s", async (expression) => {
    expect((await run(returning(expression))).files[0]!.content).toBe("undefined");
  });

  it.each([
    [
      "the constructor of their input",
      returning('ctx.constructor.constructor("return process")()'),
    ],
    ["imports", 'import fs from "node:fs";\nexport default () => ({ files: [] });'],
    ["dynamic imports", 'export default () => { import("node:fs"); return 1; };'],
    ["async functions", "export default async () => { throw new Error(); };"],
    ["other exports", "export const a = 1;\nexport default () => ({ files: [] });"],
    ["nothing to call", "const a = 1;"],
    ["errors of their own", 'export default () => { throw new Error("bad input"); };'],
  ])("fail with %s", async (_, source) => {
    await expect(run(source)).rejects.toMatchObject({ code: "LAM_E_GENERATOR_FAILED" });
  });
});

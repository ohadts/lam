import { describe, expect, it } from "vitest";
import { VALUE_FLAGS, separateForeign } from "./args.js";
import { createProgram } from "./program.js";
import { Sandbox } from "./sandbox.test-support.js";

describe("arguments without --, as PowerShell passes them", () => {
  it.each([
    ["run npm start --x", "run -- npm start --x"],
    ["-C dir run --no-up npm start -v", "-C dir run --no-up -- npm start -v"],
    ["--profile run up", "--profile run up"],
    ["exec db psql -U lam", "exec db -- psql -U lam"],
    ["exec --json db ls --json", "exec --json db -- ls --json"],
    ["run npm run x -- --y", "run -- npm run x -- --y"],
    ["run -- npm start", "run -- npm start"],
    ["exec db -- psql -U lam", "exec db -- psql -U lam"],
    ["exec db", "exec db"],
    ["up db cache", "up db cache"],
    ["run", "run"],
    ["", ""],
  ])("%j becomes %j", (given, expected) => {
    const words = (text: string): string[] => text.split(" ").filter(Boolean);
    expect(separateForeign(words(given))).toEqual(words(expected));
  });

  it("knows all global flags with a value", () => {
    const { options } = createProgram(() => Promise.resolve());
    const flags = options.filter(({ required, optional }) => required || optional);
    expect(flags.flatMap(({ short, long }) => [short, long].filter(Boolean)).sort()).toEqual(
      [...VALUE_FLAGS].sort(),
    );
  });

  it("run passes flags on to the program", async () => {
    const box = await Sandbox.project();
    const seen: string[][] = [];
    box.services.runChild = ({ command, args }) => {
      seen.push([command, ...args]);
      return Promise.resolve(0);
    };
    await box.ok("run", "tool", "--json", "-v", "x");
    expect(seen).toEqual([["tool", "--json", "-v", "x"]]);
  });
});

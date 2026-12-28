import { join } from "node:path";
import { parseMachineFile } from "@lam/core";
import { describe, expect, it } from "vitest";
import { type AssetOptions, lockOf, manifest } from "./registries.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

describe("lamctl update of built-ins", () => {
  const builtin = async (version: string, options: AssetOptions) => {
    const box = await Sandbox.project("assets: { main: { use: db, with: { size: 1 } } }\n");
    box.services = {
      catalogDir: join(box.root, "catalog"),
      releaseIndex: { indexVersion: 1, assets: {} },
    };
    const write = (next: string, given: AssetOptions) =>
      box.write("../catalog/db/asset.lam.yaml", manifest("db", next, given));
    await write(version, options);
    await box.ok("install");
    return { box, write };
  };
  const OLD = {
    params: " size: { type: integer, default: 1 }, mode: { type: string, default: a } ",
    outputs: ' url: "one", host: "h" ',
  };

  it("AC-10.16: lists what a new major changes, and asks first", async () => {
    const { box, write } = await builtin("1.0.0", OLD);
    await write("2.0.0", {
      params: " size: { type: integer, default: 5 } ",
      outputs: ' url: "two" ',
    });
    const [yaml, lock] = [await box.read("lam.yaml"), await lockOf(box)];
    // The installed release is all this CLI has, so the old one comes from the cache.
    box.services.releaseIndex = indexOf(lock);
    const asked: string[] = [];
    const answer = (text: string) => (question: string) => {
      asked.push(question);
      return Promise.resolve(text);
    };
    expect(await box.lam(["update"])).toMatchObject({ code: 2 });
    box.services.ask = answer("n");
    await box.ok("update");
    expect(asked[0]).toContain("main: 1.0.0 → 2.0.0");
    for (const line of [
      "parameter mode is gone",
      "parameter size, default: 1 → 5",
      "output host is gone",
      'output url: "one" → "two"',
    ]) {
      expect(asked[0]).toContain(line);
    }
    expect([await box.read("lam.yaml"), await lockOf(box)]).toEqual([yaml, lock]);
    box.services.ask = answer("y");
    await box.ok("update");
    expect(await lockOf(box)).toContain("version: 2.0.0");
  });

  it("AC-10.16: parameters that no longer fit, and pins, leave everything as it is", async () => {
    const { box, write } = await builtin("1.0.0", OLD);
    await write("2.0.0", { params: " other: { type: integer, default: 5 } " });
    const lock = await lockOf(box);
    box.services.releaseIndex = indexOf(lock);
    const { stderr } = await box.lam(["update", "-y"]);
    expect(stderr).toContain("LAM_E_PARAM_UNKNOWN");
    expect(await lockOf(box)).toBe(lock);

    await box.write(
      "lam.yaml",
      (await box.read("lam.yaml")).replace("use: db", 'use: "db@manifest:1.0.0"'),
    );
    await box.ok("update", "-y");
    expect(await lockOf(box)).toContain("version: 1.0.0");
  });
});

/** The release index that a CLI after the one that wrote this lock would have. */
function indexOf(lockText: string) {
  const { model } = parseMachineFile("lock", lockText, "lam.lock");
  const { manifest: identity, files } = model!.assets.main!;
  const entry = {
    manifest: identity.digest,
    files,
    package: { name: "lamctl", version: "1.0.0" },
  };
  return { indexVersion: 1 as const, assets: { [identity.name]: { [identity.version]: entry } } };
}

import { expect, it } from "vitest";
import { parseAssetManifest } from "../index.js";
import type { ResolvedInstances } from "../resolve/lock.js";
import { licenseError, missingLicenses } from "./licenses.js";
import { describeShortage, memoryShortages } from "./memory.js";

function instancesOf(specs: Record<string, string>): ResolvedInstances {
  return new Map(
    Object.entries(specs).map(([name, extra]) => {
      const { model } = parseAssetManifest(
        `apiVersion: lam.dev/v1\nkind: Asset\nmetadata: { name: a, version: 1.0.0 }\nspec:\n  services: { main: { image: "a:1" } }\n${extra}`,
        "a.yaml",
      );
      return [name, { asset: { manifest: model! } }];
    }),
  ) as unknown as ResolvedInstances;
}
const eula = (id: string) => `  eula: { id: ${id}, url: "https://example.com/${id}", text: Terms }`;

it("AC-08.12: lists each license once, unless it was accepted before or by the environment", () => {
  const instances = instancesOf({ a: eula("one"), b: eula("one"), c: eula("two"), d: "" });
  const names = [...instances.keys()];
  const missing = missingLicenses(instances, names, [], {});
  expect(missing).toMatchObject([
    { id: "one", instances: ["a", "b"] },
    { id: "two", instances: ["c"] },
  ]);
  expect(licenseError(missing)).toMatchObject({ exitCode: 3 });
  expect(licenseError(missing).hint).toContain("LAM_ACCEPT_EULA=one,two");
  const stored = [{ id: "one", acceptedAt: "2026-01-01T00:00:00Z" }];
  const ids = (...args: [typeof stored, Record<string, string>]) =>
    missingLicenses(instances, names, ...args).map(({ id }) => id);
  expect(ids(stored, {})).toEqual(["two"]);
  expect(ids(stored, { LAM_ACCEPT_EULA: "two" })).toEqual([]);
  expect(ids([], { LAM_ACCEPT_EULA: " one , two" })).toEqual([]);
  expect(ids([], { LAM_ACCEPT_EULA: "yes" })).toEqual(["one", "two"]);
  expect(missingLicenses(instances, ["d"], [], {})).toEqual([]);
});

it("AC-08.12: compares the memory of Docker with what an asset asks for", () => {
  const instances = instancesOf({
    big: "  dockerMemory: 4Gi",
    small: "  dockerMemory: 512Mi",
    x: "",
  });
  const short = (gigabytes: number) =>
    memoryShortages(instances, instances.keys(), gigabytes * 1024 ** 3);
  expect(short(8)).toEqual([]);
  // A setting of 4 GB in Docker Desktop.
  expect(short(3.8)).toEqual([]);
  expect(short(0)).toEqual([]);
  expect(short(2).map(describeShortage)).toEqual([
    "big needs Docker to have 4 GiB of memory, but it has 2.0 GiB; it may fail to start",
  ]);
  expect(short(0.25)).toHaveLength(2);
});

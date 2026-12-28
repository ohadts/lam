import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CORE_VERSION, NPM_SCOPE } from "./index.js";

it("NPM_SCOPE and CORE_VERSION match package.json", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { name: string; version: string };
  expect(manifest.name).toBe(`${NPM_SCOPE}/core`);
  expect(CORE_VERSION).toBe(manifest.version);
});

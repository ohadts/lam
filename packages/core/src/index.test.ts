import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { NPM_SCOPE } from "./index.js";

it("NPM_SCOPE matches the scope this package is published under", () => {
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { name: string };
  expect(manifest.name).toBe(`${NPM_SCOPE}/core`);
});

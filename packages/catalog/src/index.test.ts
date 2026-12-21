import { expect, it } from "vitest";
import { BUILTIN_ASSETS } from "./index.js";

it("lists each built-in asset once", () => {
  expect(new Set(BUILTIN_ASSETS).size).toBe(BUILTIN_ASSETS.length);
});

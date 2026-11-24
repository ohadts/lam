import { expect, it } from "vitest";
import { BUILTIN_ASSETS } from "./index";

it("starts with an empty catalog", () => {
  expect(BUILTIN_ASSETS).toEqual([]);
});

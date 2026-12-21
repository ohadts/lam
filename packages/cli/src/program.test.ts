import { expect, it } from "vitest";
import { createProgram } from "./program.js";

it("is named lam and describes itself in the help text", () => {
  const help = createProgram().helpInformation();
  expect(help).toContain("Usage: lam");
  expect(help).toContain("--version");
});

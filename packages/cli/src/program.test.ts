import { expect, it } from "vitest";
import { createProgram } from "./program.js";

it("is named lamctl and describes itself in the help text", () => {
  const help = createProgram().helpInformation();
  expect(help).toContain("Usage: lamctl");
  expect(help).toContain("--version");
});

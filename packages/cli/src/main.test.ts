import { expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };

it("declares the lam bin", () => {
  expect(pkg.bin.lam).toBe("./dist/cli.js");
});

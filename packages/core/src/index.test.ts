import { describe, expect, it } from "vitest";
import { LAM_SCOPE } from "./index";

describe("core", () => {
  it("exposes the package scope constant", () => {
    expect(LAM_SCOPE).toBe("@lam");
  });
});

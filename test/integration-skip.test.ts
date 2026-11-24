import { execa } from "execa";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { dockerAvailable } from "@lam/testkit";

const root = fileURLToPath(new URL("..", import.meta.url));

it.skipIf(dockerAvailable())(
  "AC-00.5: without Docker, test:integration exits 0 and prints the skip banner",
  async () => {
    const r = await execa("pnpm", ["test:integration"], { cwd: root, reject: false, all: true });
    expect(r.exitCode).toBe(0);
    expect(r.all).toContain("SKIPPED: Docker not available");
  },
);

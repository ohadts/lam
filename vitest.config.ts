import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// Same condition as tsconfig.base.json: use workspace packages from source, no build needed.
const conditions = ["lam-source"];

const DOCKER_SETUP = "./packages/testkit/src/docker-global-setup.ts";
const INTEGRATION = "**/*.integration.test.ts";
/** Tests that measure time, and would measure the other tests as well if they ran together. */
const TIMED = "**/*.timed.test.ts";
/** Conformance tests of catalog assets. Each runs its steps with and without Docker. */
const CONFORMANCE = "packages/catalog/assets/*/test.spec.ts";
const SMOKE = "**/*.smoke.test.ts";
const IGNORED = ["**/node_modules/**", "**/dist/**"];

// Published with sourcemaps whose sources are missing, which makes Vite print a warning per file.
const ACTIONS_PACKAGES = /@actions\/(workflow-parser|expressions)\/.*\.js$/;

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    // Used by `pnpm test:coverage`. The limits are those of specs/06 §3.
    coverage: {
      provider: "v8",
      reporter: ["text-summary"],
      include: ["packages/core/src/**", "packages/cli/src/**"],
      exclude: ["**/*.test-support.ts", "**/*.test.ts"],
      thresholds: {
        "packages/core/src/**": { lines: 90 },
        "packages/cli/src/**": { lines: 75 },
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts", CONFORMANCE],
          exclude: [...IGNORED, INTEGRATION, TIMED, SMOKE],
          // The disks of CI machines can be many times slower (ADR-183).
          testTimeout: process.env.CI ? 20_000 : 5_000,
        },
      },
      {
        // Checks on the repository itself: lint rules, scripts, CI workflow.
        extends: true,
        plugins: [
          {
            name: "drop-broken-sourcemaps",
            enforce: "pre",
            load(id) {
              if (!ACTIONS_PACKAGES.test(id)) return null;
              return readFileSync(id, "utf8").replace(/^\/\/# sourceMappingURL=.*$/m, "");
            },
          },
        ],
        test: {
          name: "repo",
          include: ["tests/repo/**/*.test.ts"],
          testTimeout: 60_000,
          // These import JSON without the import attribute Node requires; let Vite handle it.
          server: { deps: { inline: [ACTIONS_PACKAGES] } },
        },
      },
      {
        // Suites that need Docker. Declare them with describeDocker() from @lam/testkit.
        extends: true,
        test: {
          name: "integration",
          include: [INTEGRATION, CONFORMANCE],
          exclude: IGNORED,
          globalSetup: [DOCKER_SETUP, "./e2e/src/package-setup.ts"],
          testTimeout: 180_000,
          hookTimeout: 180_000,
          // The machines of GitHub have four cores (ADR-185).
          maxWorkers: process.env.CI ? 4 : 8,
        },
      },
      {
        // Runs alone, one file at a time, after the other projects.
        extends: true,
        test: {
          name: "timed",
          include: [TIMED],
          exclude: IGNORED,
          globalSetup: [DOCKER_SETUP, "./e2e/src/package-setup.ts"],
          testTimeout: 180_000,
          hookTimeout: 180_000,
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
      {
        // Black-box tests that spawn the built binary without Docker.
        extends: true,
        test: {
          name: "e2e",
          include: ["e2e/src/**/*.test.ts"],
          exclude: [...IGNORED, INTEGRATION, TIMED, SMOKE],
          testTimeout: 30_000,
        },
      },
      {
        // Real Docker on a developer machine, run before each release.
        extends: true,
        test: {
          name: "smoke",
          include: [SMOKE],
          exclude: IGNORED,
          globalSetup: [DOCKER_SETUP],
          testTimeout: 180_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});

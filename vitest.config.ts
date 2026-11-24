import { defineConfig } from "vitest/config";

const DOCKER_TESTS = "**/*.docker.test.ts";
const SMOKE_TESTS = "**/*.smoke.test.ts";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: ["packages/*/src/**/*.test.ts"],
          exclude: [DOCKER_TESTS, SMOKE_TESTS],
          testTimeout: 5_000,
        },
      },
      {
        test: {
          name: "integration",
          include: [`packages/*/src/${DOCKER_TESTS}`, `e2e/${DOCKER_TESTS}`],
          globalSetup: ["./test/docker-banner.ts"],
          testTimeout: 180_000,
          hookTimeout: 180_000,
        },
      },
      {
        test: {
          name: "e2e",
          include: ["e2e/**/*.test.ts"],
          exclude: [DOCKER_TESTS, SMOKE_TESTS],
          testTimeout: 30_000,
        },
      },
      {
        test: { name: "smoke", include: [SMOKE_TESTS], testTimeout: 600_000 },
      },
      {
        test: { name: "repo", include: ["test/**/*.test.ts"], testTimeout: 120_000 },
      },
    ],
  },
});

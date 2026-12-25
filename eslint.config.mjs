import { fileURLToPath } from "node:url";
import eslint from "@eslint/js";
import n from "eslint-plugin-n";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

const SCOPE = "@lam";

/**
 * Dependency direction (specs/01 §1). `imports` lists the internal packages each package may
 * use at runtime, `types` those it may only `import type` from. Anything else is a lint error.
 */
const PACKAGES = {
  core: { imports: [], types: [] },
  "runtime-docker": { imports: ["core"], types: [] },
  // Its conformance tests start the assets for real.
  catalog: { imports: [], types: ["core"], tests: ["core", "runtime-docker"] },
  testkit: { imports: ["core"], types: [] },
  cli: { imports: ["core", "runtime-docker", "catalog"], types: [] },
};

const SUBPROCESS_MESSAGE =
  "Only runtime-docker, cli/src/run and test-only code may spawn processes. Go through the Runtime interface.";

/** Files allowed to spawn processes (specs/06 §1, ADR-101). */
const MAY_SPAWN = [
  "packages/runtime-docker/src/**",
  "packages/cli/src/run/**",
  "packages/testkit/src/**",
  // Tests that run the built program or look at Docker directly.
  "packages/cli/src/**/*.integration.test.ts",
  "packages/cli/src/docker-sandbox.test-support.ts",
  "packages/cli/src/postgres.test-support.ts",
];

const TEST_FILES = "**/*.{test,test-support}.ts";

function restrictedImports(pkg, { maySpawn, isTest }) {
  const { imports, types, tests = [] } = PACKAGES[pkg];
  // Tests may use testkit, except in core: testkit depends on core, so that would be a cycle.
  const allowed = isTest && pkg !== "core" ? [...imports, ...tests, "testkit"] : imports;
  const patterns = [];
  for (const other of Object.keys(PACKAGES)) {
    if (other === pkg || allowed.includes(other)) continue;
    const typesOnly = types.includes(other);
    patterns.push({
      regex: `^${SCOPE}/${other}(/|$)`,
      allowTypeImports: typesOnly,
      message: typesOnly
        ? `${pkg} may only use \`import type\` from ${other} (specs/01 §1).`
        : `${pkg} must not depend on ${other} (specs/01 §1).`,
    });
  }
  patterns.push({
    regex: `\\.\\./(packages/)?(${Object.keys(PACKAGES).join("|")})/(src|dist)(/|$)`,
    message: "Import other packages by name, not by relative path.",
  });
  if (!maySpawn) {
    patterns.push({
      regex: "^((node:)?child_process|execa)$",
      message: SUBPROCESS_MESSAGE,
    });
  }
  return ["error", { patterns }];
}

const packageRules = Object.keys(PACKAGES).flatMap((pkg) => {
  const files = [`packages/${pkg}/src/**/*.ts`];
  const spawnFiles = MAY_SPAWN.filter((glob) => glob.startsWith(`packages/${pkg}/`));
  const block = (blockFiles, options) => ({
    files: blockFiles,
    rules: { "@typescript-eslint/no-restricted-imports": restrictedImports(pkg, options) },
  });
  const both = (globs, maySpawn) => [
    block(globs, { maySpawn, isTest: false }),
    // Nested array = AND: files matching the package glob that are also tests.
    block(
      globs.map((glob) => [glob, TEST_FILES]),
      { maySpawn, isTest: true },
    ),
  ];
  return [...both(files, false), ...(spawnFiles.length > 0 ? both(spawnFiles, true) : [])];
});

export default defineConfig(
  globalIgnores(["**/dist/", "**/coverage/", "**/node_modules/", ".claude/"]),
  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  n.configs["flat/recommended-module"],
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: fileURLToPath(new URL(".", import.meta.url)),
      },
    },
    rules: {
      // TypeScript already resolves imports, and does so with our custom export condition.
      "n/no-missing-import": "off",
      // cli bundles its workspace dependencies, so they are devDependencies on purpose (ADR-102).
      "n/no-unpublished-import": "off",
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    // `import()` bypasses no-restricted-imports.
    files: ["packages/*/src/**/*.ts"],
    ignores: MAY_SPAWN,
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression[source.value=/^((node:)?child_process|execa)$/]",
          message: SUBPROCESS_MESSAGE,
        },
      ],
    },
  },
  {
    // Tell the shebang rule that src/cli.ts is what `bin` points at once built.
    files: ["packages/cli/src/cli.ts"],
    rules: {
      "n/hashbang": ["error", { convertPath: { "src/*.ts": ["^src/(.+)\\.ts$", "dist/$1.js"] } }],
    },
  },
  ...packageRules,
  { files: ["**/*.mjs"], extends: [tseslint.configs.disableTypeChecked] },
);

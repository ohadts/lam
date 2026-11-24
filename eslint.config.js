// @ts-check
import js from "@eslint/js";
import n from "eslint-plugin-n";
import tseslint from "typescript-eslint";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** Internal packages each package may import at runtime (specs/01 §1). */
const allowedDeps = {
  core: [],
  "runtime-docker": ["core"],
  catalog: [], // core is allowed as type-only, see below
  cli: ["core", "runtime-docker", "catalog"],
  testkit: ["core"],
};
const ALL = Object.keys(allowedDeps);

/** Places allowed to spawn processes (specs/06 §1). */
const PROCESS_ALLOWED = [
  "packages/runtime-docker/src/**",
  "packages/cli/src/run/**",
  // ADR-100: describeDocker needs `docker info`; test-only helper.
  "packages/testkit/src/docker.ts",
];
const processBan = [
  {
    name: "child_process",
    message: "Spawn processes only via the Runtime (runtime-docker) or cli/src/run.",
  },
  {
    name: "node:child_process",
    message: "Spawn processes only via the Runtime (runtime-docker) or cli/src/run.",
  },
  {
    name: "execa",
    message: "Spawn processes only via the Runtime (runtime-docker) or cli/src/run.",
  },
];

/** One combined rule per package (flat config does not merge rule options). */
function restrictions(pkg, { banProcesses }) {
  const forbidden = ALL.filter((p) => p !== pkg && !allowedDeps[pkg].includes(p));
  const paths = [
    ...(banProcesses ? processBan : []),
    ...forbidden.map((p) => ({
      name: `@lam/${p}`,
      message: `@lam/${pkg} must not depend on @lam/${p} (specs/01 §1).`,
      ...(pkg === "catalog" && p === "core" ? { allowTypeImports: true } : {}),
    })),
  ];
  return ["error", { paths }];
}

const perPackage = ALL.flatMap((pkg) => [
  {
    files: [`packages/${pkg}/src/**/*.ts`],
    rules: {
      "@typescript-eslint/no-restricted-imports": restrictions(pkg, { banProcesses: true }),
    },
  },
  {
    files: PROCESS_ALLOWED.filter((g) => g.startsWith(`packages/${pkg}/`)),
    rules: {
      "@typescript-eslint/no-restricted-imports": restrictions(pkg, { banProcesses: false }),
    },
  },
  {
    // tests may additionally use the testkit
    files: [`packages/${pkg}/src/**/*.test.ts`],
    rules: {
      "@typescript-eslint/no-restricted-imports": (() => {
        const [lvl, opts] = restrictions(pkg, {
          banProcesses: !PROCESS_ALLOWED.some((g) => g.startsWith(`packages/${pkg}/src/**`)),
        });
        return [lvl, { paths: opts.paths.filter((p) => p.name !== "@lam/testkit") }];
      })(),
    },
  },
]).filter((c) => c.files.length > 0);

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", ".lam/**"] },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  n.configs["flat/recommended-module"],
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ["*.js"] },
        tsconfigRootDir: dirname(fileURLToPath(import.meta.url)),
      },
    },
    rules: {
      // TypeScript + bundler resolution handles these; eslint-plugin-n gets them wrong for workspace TS.
      "n/no-missing-import": "off",
      "n/no-unpublished-import": "off",
      "n/no-extraneous-import": "off",
      "n/hashbang": "off",
      "n/no-unsupported-features/node-builtins": ["error", { version: ">=20.0.0" }],
      "n/no-unsupported-features/es-syntax": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  ...perPackage,
  {
    files: ["**/*.js"],
    ...tseslint.configs.disableTypeChecked,
  },
);

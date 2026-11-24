import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/main.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  clean: true,
  // Workspace packages are source-only; bundle them into the single dist/cli.js.
  noExternal: [/^@lam\//],
  banner: { js: "#!/usr/bin/env node" },
});

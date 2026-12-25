import { copyFile, mkdir, readdir } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** Everything but the conformance tests. */
const isShipped = ({ name, parentPath }: { name: string; parentPath: string }) =>
  name !== "test.spec.ts" && basename(parentPath) !== "fixtures";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: "esm",
  target: "node20",
  clean: true,
  // The built-in assets travel next to the bundle, where catalogDir() looks for them.
  async onSuccess() {
    const from = folder("../catalog/assets/");
    for (const entry of await readdir(from, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !isShipped(entry)) continue;
      const source = join(entry.parentPath, entry.name);
      const target = join(folder("./dist/assets/"), relative(from, source));
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
    }
  },
  // Bundle the workspace packages, from source, into the single published file.
  noExternal: [/^@lam\//],
  esbuildOptions(options) {
    options.conditions = ["lam-source"];
  },
});

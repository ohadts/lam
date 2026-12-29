/**
 * Packs the built CLI into a folder and says what is in it.
 *
 *   tsx --conditions lam-source scripts/release/package.ts <folder>
 */
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { argv, env } from "node:process";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { readTar } from "../../packages/core/src/util/tar.js";
import { root } from "./criteria.js";

export type PackageFiles = Map<string, Buffer>;

/** Files of a package as npm unpacks them, by path. */
export async function packageFiles(path: string): Promise<PackageFiles> {
  const files: PackageFiles = new Map();
  await readTar({ name: path, gzip: true }, ({ name, type }) => {
    if (type !== "file") throw new Error(`${path} contains ${name}, which is not a plain file`);
    const chunks: Buffer[] = [];
    return {
      write: (chunk) => void chunks.push(Buffer.from(chunk)),
      end: () => void files.set(name.replace(/^package\//, ""), Buffer.concat(chunks)),
    };
  });
  return files;
}

const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

/** `pnpm pack` writes the packages of the workspace in another order each time. It means nothing. */
function withSortedDependencies(manifest: Buffer): string {
  return JSON.stringify(JSON.parse(manifest.toString("utf8")), (key, value: unknown) =>
    /dependencies$/i.test(key) &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/** Depends on names and contents only: packing the same files twice gives different archives. */
export async function packageDigest(path: string): Promise<string> {
  const files = [...(await packageFiles(path))].map(
    ([name, data]) =>
      `${name} ${sha256(name === "package.json" ? withSortedDependencies(data) : data)}\n`,
  );
  return `sha256:${sha256(files.sort().join(""))}`;
}

/** Build and pack the CLI. pnpm replaces the versions that only this workspace knows. */
export async function packCli(folder: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const cwd = join(root, "packages/cli");
  // The shell finds pnpm on Windows, where it is a script. Nothing in it comes from outside.
  await execa("pnpm run build", { cwd, shell: true });
  await execa("pnpm", ["pack", "--pack-destination", resolve(folder)], { cwd });
  const found = (await readdir(folder)).filter((name) => /^lamctl-.*\.tgz$/.test(name));
  if (found.length !== 1) throw new Error(`expected one package in ${folder}, not ${found.length}`);
  return join(folder, found[0]!);
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const path = await packCli(argv[2] ?? "release");
  const files = await packageFiles(path);
  const size = [...files.values()].reduce((sum, { length }) => sum + length, 0);
  const text = [
    `Package: ${path}`,
    `Content: ${await packageDigest(path)}`,
    `Files: ${files.size}, ${Math.round(size / 1024)} KB unpacked, without dependencies`,
  ].join("\n\n");
  console.log(text);
  // The person who does the smoke runs copies the digest from here.
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

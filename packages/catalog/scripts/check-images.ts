/** Checks that every image of the catalog exists for all platforms: `pnpm catalog:check-images`. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { issuesToError, loadAssetManifest } from "@lam/core";
import { DockerRuntime } from "@lam/runtime-docker";
import { BUILTIN_ASSETS, catalogDir } from "../src/index.js";
import { checkImages } from "./images.js";

const manifests = await Promise.all(
  BUILTIN_ASSETS.map(async (name) => {
    const path = join(catalogDir(), name, "asset.lam.yaml");
    const { model, issues } = await loadAssetManifest(path);
    if (!model) throw issuesToError(issues, path);
    return model;
  }),
);
const imageCacheDir = await mkdtemp(join(tmpdir(), "lam-images-"));
try {
  const { images } = new DockerRuntime({
    env: process.env,
    platform: process.platform,
    imageCacheDir,
    labels: {},
  });
  const reports = await checkImages(manifests, (image) => images.resolve(image));
  for (const { asset, image, platforms, problem } of reports) {
    const found = platforms === undefined ? "not found" : platforms.join(", ");
    console.log(`${problem ? "FAIL" : "ok  "}  ${asset.padEnd(10)} ${image.padEnd(48)} ${found}`);
    if (problem) console.log(`      ${problem}`);
  }
  if (reports.some(({ problem }) => problem !== undefined)) process.exitCode = 1;
} finally {
  await rm(imageCacheDir, { recursive: true, force: true });
}

import { fileURLToPath } from "node:url";
import { CORE_VERSION, DiskTree, type ReleaseIndex, canonicalJson, loadAsset } from "@lam/core";

const assetsDir = fileURLToPath(new URL("../assets/", import.meta.url));

/**
 * The index with the assets as they are now. What an earlier version of the CLI shipped can never
 * change, because projects are locked to it.
 */
export async function currentIndex(
  known: ReleaseIndex,
  names: readonly string[],
  { cliVersion = CORE_VERSION, dir = assetsDir } = {},
): Promise<ReleaseIndex> {
  const assets = structuredClone(known.assets);
  for (const name of names) {
    const asset = await loadAsset(new DiskTree(`${dir}/${name}`), "asset.lam.yaml", {
      source: "builtin",
      label: name,
    });
    const { version } = asset.manifest.metadata;
    const generator = asset.manifest.spec.generator?.replace(/^\.\//, "");
    const content = {
      manifest: asset.manifestDigest,
      ...(generator === undefined
        ? {}
        : { generator: asset.fileDigests.find(({ path }) => path === generator)!.digest }),
      files: asset.fileDigests.map(({ path, digest }) => ({ path, digest })),
    };
    const releases = (assets[name] ??= {});
    const released = releases[version];
    if (released && released.package.version !== cliVersion) {
      const same =
        canonicalJson({ ...content, package: released.package }) === canonicalJson(released);
      if (same) continue;
      throw new Error(
        `${name} ${version} was released with ${released.package.version} and has changed since; raise metadata.version`,
      );
    }
    releases[version] = { ...content, package: { name: "@lam/cli", version: cliVersion } };
  }
  return { indexVersion: 1, assets };
}

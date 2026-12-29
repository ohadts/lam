import type { LockFile } from "../schema/machine-files.js";

/** Docker on ARM also runs images for Intel, slowly. The other way round it usually does not. */
const EMULATED: Readonly<Record<string, string>> = { "linux/arm64": "linux/amd64" };

/** The variant of an image to use on a platform: its own, else one that can be emulated there. */
export function variantFor(
  digests: Readonly<Record<string, string>>,
  platform: string,
): { platform: string; digest: string } | undefined {
  for (const candidate of [platform, EMULATED[platform]]) {
    const digest = candidate === undefined ? undefined : digests[candidate];
    if (digest !== undefined) return { platform: candidate!, digest };
  }
  return undefined;
}

/** Images of the instances that only run emulated on a platform, as `instance (image)`. */
export function emulatedImages(
  lock: LockFile,
  names: readonly string[],
  platform: string,
): string[] {
  return names.flatMap((name) =>
    Object.values(lock.assets[name]!.images)
      .filter(({ digests }) => (variantFor(digests, platform)?.platform ?? platform) !== platform)
      .map(({ ref }) => `${name} (${ref})`),
  );
}

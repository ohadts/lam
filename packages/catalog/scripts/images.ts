import { type AssetManifest, imageReferences, validateParameters } from "@lam/core";

/** Platforms every image should support: PCs, and Macs with Apple silicon. */
export const PLATFORMS = ["linux/amd64", "linux/arm64"];

/** Every image an asset can use, for all versions it offers. */
export function imagesOf(manifest: AssetManifest): string[] {
  const { versionParam, parameters } = manifest.spec;
  const versions = versionParam === undefined ? undefined : parameters[versionParam]?.enum;
  const variants = versions?.map((version) => ({ [versionParam!]: version })) ?? [{}];
  return [
    ...new Set(
      variants.flatMap((given) => {
        const { values } = validateParameters(parameters, given);
        return Object.values(imageReferences(manifest, values!));
      }),
    ),
  ];
}

export interface ImageReport {
  asset: string;
  image: string;
  /** Platforms the registry offers, or undefined when it does not know the image. */
  platforms: string[] | undefined;
  problem?: string;
}

/** Compare what the registries offer with what the manifests promise. */
export function checkImages(
  manifests: readonly AssetManifest[],
  resolve: (image: string) => Promise<Record<string, string>>,
): Promise<ImageReport[]> {
  return Promise.all(
    manifests.flatMap((manifest) =>
      imagesOf(manifest).map(async (image): Promise<ImageReport> => {
        const { metadata, spec } = manifest;
        const report = { asset: metadata.name, image };
        try {
          const offered = Object.keys(await resolve(image));
          const platforms = PLATFORMS.filter((platform) => offered.includes(platform));
          const promised = spec.platforms ?? PLATFORMS;
          const differs = PLATFORMS.filter(
            (platform) => platforms.includes(platform) !== promised.includes(platform),
          );
          if (differs.length === 0) return { ...report, platforms };
          const problem = `spec.platforms and the registry disagree about ${differs.join(", ")}`;
          return { ...report, platforms, problem };
        } catch (error) {
          return { ...report, platforms: undefined, problem: (error as Error).message };
        }
      }),
    ),
  );
}

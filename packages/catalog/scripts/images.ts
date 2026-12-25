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
export async function checkImages(
  manifests: readonly AssetManifest[],
  resolve: (image: string) => Promise<Record<string, string>>,
): Promise<ImageReport[]> {
  const reports = await Promise.all(
    manifests.map(async (manifest) => {
      const { metadata, spec } = manifest;
      const found = await Promise.all(
        imagesOf(manifest).map(async (image): Promise<ImageReport> => {
          const report = { asset: metadata.name, image };
          try {
            const offered = Object.keys(await resolve(image));
            const platforms = PLATFORMS.filter((platform) => offered.includes(platform));
            return { ...report, platforms };
          } catch (error) {
            return { ...report, platforms: undefined, problem: (error as Error).message };
          }
        }),
      );
      const promised = spec.platforms ?? PLATFORMS;
      // One image without a platform is reason enough to leave the platform out.
      const possible = PLATFORMS.filter((platform) =>
        found.every(({ platforms }) => platforms?.includes(platform)),
      );
      return found.map((report): ImageReport => {
        const { platforms } = report;
        if (platforms === undefined) return report;
        const differs = PLATFORMS.filter((platform) =>
          promised.includes(platform) ? !platforms.includes(platform) : possible.includes(platform),
        );
        if (differs.length === 0) return report;
        const problem = `spec.platforms and the registry disagree about ${differs.join(", ")}`;
        return { ...report, problem };
      });
    }),
  );
  return reports.flat();
}

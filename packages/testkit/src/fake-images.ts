import { createHash } from "node:crypto";
import { type TarSource, writeTar } from "@lam/core";

const sha256 = (content: string): string =>
  `sha256:${createHash("sha256").update(content).digest("hex")}`;
const blob = (digest: string): string => `blobs/${digest.replace(":", "/")}`;

export interface FakeImage {
  /** Digest of the manifest, as lam.lock records it. */
  digest: string;
  manifest: string;
  config: string;
  layer: string;
}

/** A tiny image whose parts refer to each other like those of a real one. */
export function fakeImage(ref: string, platform: string): FakeImage {
  const [os, architecture] = platform.split("/");
  const layer = `files of ${ref} for ${platform}`;
  const diff = sha256(layer);
  const config = JSON.stringify({ os, architecture, rootfs: { type: "layers", diff_ids: [diff] } });
  const manifest = JSON.stringify({
    schemaVersion: 2,
    config: { digest: sha256(config), size: config.length },
    layers: [{ digest: diff, size: layer.length }],
  });
  return { digest: sha256(manifest), manifest, config, layer };
}

/** Write an image as `docker save` does. Tests replace parts of it to damage it. */
export async function saveFakeImage(
  path: string,
  { digest, manifest, config, layer }: FakeImage,
  name: string,
  replace: (files: Map<string, string>) => void = () => undefined,
): Promise<void> {
  const configFile = blob(sha256(config));
  const layerFile = blob(sha256(layer));
  const annotations = { "io.containerd.image.name": name };
  const files = new Map([
    [
      "manifest.json",
      JSON.stringify([{ Config: configFile, RepoTags: [name], Layers: [layerFile] }]),
    ],
    ["index.json", JSON.stringify({ manifests: [{ digest, annotations }] })],
    [blob(digest), manifest],
    [configFile, config],
    [layerFile, layer],
  ]);
  replace(files);
  const sources = [...files].map(([file, text]): TarSource => ({
    name: file,
    content: Buffer.from(text),
  }));
  await writeTar(path, sources);
}

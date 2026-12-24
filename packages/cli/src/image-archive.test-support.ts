import { DockerRuntime } from "@lam/runtime-docker";

// Saves or loads an image the way `lam cache` will. Arguments: save|load <dir> <file> <ref> <digest>
const [action, imageCacheDir = "", file = "", ref = "", digest = ""] = process.argv.slice(2);
const { images } = new DockerRuntime({
  env: process.env,
  platform: process.platform,
  imageCacheDir,
});
if (action === "save") await images.save(ref, digest, file);
else await images.load(file);

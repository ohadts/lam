import { readFile } from "node:fs/promises";
import { type Environment, type ImageMetadataSource, LamError } from "@lam/core";

/**
 * Where image digests come from. The Docker adapter arrives with the runtime engine in stage 03.
 * LAM's own tests set LAM_RUNTIME=fake and supply the digests in a JSON file, so that no made-up
 * digest can ever come from the CLI itself.
 */
export function imageSource(env: Environment): ImageMetadataSource {
  if (env.LAM_RUNTIME === "fake") {
    const file = env.LAM_FAKE_IMAGES;
    return {
      async resolve(ref) {
        const known = file
          ? (JSON.parse(await readFile(file, "utf8")) as Record<string, Record<string, string>>)
          : {};
        const digests = known[ref];
        if (digests) return digests;
        throw new LamError("LAM_E_FETCH_FAILED", `the fake runtime has no image ${ref}`, {
          hint: "add it to the file named by LAM_FAKE_IMAGES",
        });
      },
    };
  }
  return {
    resolve(ref) {
      return Promise.reject(
        new LamError("LAM_E_RUNTIME_UNAVAILABLE", `cannot look up the digest of ${ref}`, {
          hint: "this development version of lam cannot talk to Docker yet",
        }),
      );
    },
  };
}

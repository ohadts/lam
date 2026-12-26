import { readFile } from "node:fs/promises";
import { type Environment, LamError, type Runtime } from "@lam/core";

/**
 * Stands in for Docker when LAM_RUNTIME=fake, so that the built program can be tested without it.
 * It knows the images in the file named by LAM_FAKE_IMAGES and runs no containers (ADR-121).
 */
export function fakeImageRuntime(env: Environment): Runtime {
  const refuse = (): never => {
    throw new LamError("LAM_E_RUNTIME_UNAVAILABLE", "the fake runtime runs no containers", {
      hint: "unset LAM_RUNTIME",
    });
  };
  const digestsOf = async (ref: string): Promise<Record<string, string>> => {
    const file = env.LAM_FAKE_IMAGES;
    const known = file
      ? (JSON.parse(await readFile(file, "utf8")) as Record<string, Record<string, string>>)
      : {};
    if (known[ref]) return known[ref];
    throw new LamError("LAM_E_FETCH_FAILED", `the fake runtime has no image ${ref}`, {
      hint: "add it to the file named by LAM_FAKE_IMAGES",
    });
  };
  return {
    id: "fake",
    detect: () => Promise.resolve({ version: "fake", platform: "linux/amd64", memoryBytes: 0 }),
    observe: () => Promise.resolve({ services: [], volumes: [], networks: [], unknown: [] }),
    prepare: refuse,
    create: refuse,
    start: refuse,
    stop: refuse,
    remove: refuse,
    removeNetworks: refuse,
    removeVolumes: refuse,
    logs: refuse,
    stats: () => Promise.resolve(new Map()),
    exec: refuse,
    copyTo: refuse,
    copyFrom: refuse,
    exportVolume: refuse,
    importVolume: refuse,
    images: {
      resolve: digestsOf,
      locate: async (ref, digest) => {
        await digestsOf(ref);
        return { status: "present", reference: `${ref}@${digest}` };
      },
      pull: refuse,
      manifest: refuse,
      storeManifest: refuse,
      archiveName: refuse,
      save: refuse,
      load: refuse,
    },
  };
}

import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Digests = Record<string, string>;

const LIFETIME_MS = 24 * 60 * 60 * 1000;

/**
 * Ask the registry for each tag once a day on a machine, whatever the number of test files. Docker
 * Hub allows 100 questions an hour, which two runs of all suites exceed. Failures are not kept.
 */
export function rememberDigests(
  images: { resolve: (ref: string) => Promise<Digests> },
  dir = join(tmpdir(), "lam-test-digests"),
): void {
  const resolve = images.resolve.bind(images);
  images.resolve = async (ref) => {
    const file = join(dir, `${createHash("sha256").update(ref).digest("hex")}.json`);
    try {
      const { mtimeMs } = await stat(file);
      if (Date.now() - mtimeMs < LIFETIME_MS) {
        return JSON.parse(await readFile(file, "utf8")) as Digests;
      }
    } catch {
      // Not there yet, or not readable: ask again.
    }
    const digests = await resolve(ref);
    await mkdir(dir, { recursive: true });
    // Other processes never see half a file.
    const draft = `${file}.${process.pid}`;
    await writeFile(draft, JSON.stringify(digests));
    await rename(draft, file).catch(() => undefined);
    return digests;
  };
}

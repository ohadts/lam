import { mkdtemp, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { rememberDigests } from "./digests.js";

it("asks once a day for each tag, and again after a failure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lam-digests-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const asked: string[] = [];
  let fails = true;
  /** As another test process would. */
  const ask = (ref: string) => {
    const images = {
      resolve: (name: string) => {
        asked.push(name);
        if (fails) return Promise.reject(new Error("too many requests"));
        return Promise.resolve({ "linux/amd64": `sha256:${name}` });
      },
    };
    rememberDigests(images, dir);
    return images.resolve(ref);
  };

  await expect(ask("a:1")).rejects.toThrow("too many requests");
  fails = false;
  for (let i = 0; i < 2; i++) expect(await ask("a:1")).toEqual({ "linux/amd64": "sha256:a:1" });
  expect(await ask("a:2")).toEqual({ "linux/amd64": "sha256:a:2" });
  expect(asked).toEqual(["a:1", "a:1", "a:2"]);

  const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000);
  for (const name of await readdir(dir)) await utimes(join(dir, name), yesterday, yesterday);
  await ask("a:1");
  expect(asked).toHaveLength(4);
});

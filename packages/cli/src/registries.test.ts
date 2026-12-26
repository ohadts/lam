import { rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TIMEOUT, TeamRepository, entriesOf, lockOf, manifest } from "./registries.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

describe("Git registries", () => {
  it("AC-10.5: a clone of the project installs from the cache offline", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const team = await TeamRepository.create(box);
    await team.release("foo", "1.0.0");
    await box.ok("registry", "add", "team", team.url);
    await box.ok("install", "team/foo");
    // Windows may still have a file of it open.
    const patient = { recursive: true, maxRetries: 20, retryDelay: 100 };
    await rm(join(box.root, "team.git"), patient);
    // Without the copy of the repository too: the files of installed assets are cached.
    await rm(join(box.root, "home", "registries"), patient);
    await box.write("../clone/lam.yaml", await box.read("lam.yaml"));
    await box.write("../clone/lam.lock", await lockOf(box));
    const clone = join(box.root, "clone");
    const { code, stderr } = await box.lam(["install", "--offline"], clone);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(await box.read("../clone/lam.lock")).toBe(await lockOf(box));
  });

  it("AC-10.6: one name in two registries has to be qualified", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    for (const name of ["one", "two"]) {
      const repository = await TeamRepository.create(box, name);
      await repository.release("foo", "1.0.0");
      await repository.release("redis", "1.0.0");
      await box.ok("registry", "add", name, repository.url);
    }
    const { stderr, code } = await box.lam(["install", "foo"]);
    expect(stderr).toMatch(/LAM_E_AMBIGUOUS_ASSET[^]*one\/foo, two\/foo/);
    expect(code).toBe(3);
    // Built-ins come first, and a qualified name only means its registry.
    await box.ok("install", "redis");
    await box.ok("install", "two/redis", "--as", "other");
    expect(await entriesOf(box)).toMatchObject({
      other: { ref: "two/redis", source: "git" },
      redis: { ref: "redis", source: "builtin" },
    });
    const { stdout } = await box.ok("search", "foo");
    expect(stdout).toMatch(/one\/foo +one +The foo/);
    expect(stdout).toMatch(/two\/foo +two +The foo/);
  });

  it("AC-10.9: a project's registry comes before a global one of that name", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const mine = await TeamRepository.create(box, "mine");
    await mine.release("foo", "1.0.0");
    const theirs = await TeamRepository.create(box, "theirs");
    await theirs.release("foo", "3.0.0");
    await box.ok("registry", "--global", "add", "team", theirs.url);
    await box.ok("install", "foo", "--as", "global");
    await box.ok("registry", "add", "team", mine.url);
    await box.ok("install", "team/foo", "--as", "project");
    const lock = await lockOf(box);
    expect(lock).toMatch(/global:[^]*theirs\.git[^]*version: 3\.0\.0/);
    expect(lock).toMatch(/project:[^]*mine\.git[^]*version: 1\.0\.0/);
    const list = JSON.parse((await box.ok("registry", "list", "--json")).stdout) as unknown;
    expect(list).toMatchObject({
      scope: "project",
      registries: [{ name: "team", description: "Assets of mine" }],
    });
    const all = JSON.parse(
      (await box.ok("registry", "--global", "list", "--json")).stdout,
    ) as unknown;
    expect(all).toMatchObject({ scope: "global", registries: [{ locator: `git+${theirs.url}` }] });
    // The global one still answers to the name, so the project's may go.
    await box.ok("registry", "remove", "team");
    const used = await box.lam(["registry", "remove", "team"]);
    expect(used.stderr).toContain("there is no registry named team");
  });

  it(
    "AC-10.9: installs a repository directly, at a pinned tag, branch or commit",
    TIMEOUT,
    async () => {
      const box = await Sandbox.project("assets: {}\n");
      const team = await TeamRepository.create(box);
      await team.release("foo", "1.0.0");
      const commit = team.git("rev-parse", "HEAD").trim();
      await team.release("foo", "2.0.0");
      const base = `git+${team.url}#assets/foo`;
      await box.ok("install", `${base}@foo@1.0.0`, "--as", "tag");
      await box.ok("install", `${base}@${commit.slice(0, 12)}`, "--as", "commit");
      await box.ok("install", `${base}@main`, "--as", "branch");
      await box.ok("install", `${base}/asset.lam.yaml`, "--as", "file");
      const lock = await lockOf(box);
      expect(lock).toMatch(new RegExp(`tag:[^]*commit: ${commit}[^]*subpath: assets/foo`));
      expect(lock.match(/version: 1\.0\.0/g)).toHaveLength(2);
      expect(lock.match(/version: 2\.0\.0/g)).toHaveLength(2);
      for (const [ref, message] of [
        [`${base}@nothing`, "no branch, tag or commit nothing"],
        [`git+${team.url}#assets/bar`, "has no file assets/bar/asset.lam.yaml"],
        [`git+${team.url}x`, "LAM_E_FETCH_FAILED"],
      ] as const) {
        expect((await box.lam(["install", ref, "--as", "x"])).stderr).toContain(message);
      }
    },
  );

  it("uses the manifest on the default branch when there are no tags", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const team = await TeamRepository.create(box);
    await team.write("assets/foo/asset.lam.yaml", manifest("foo", "1.4.0"));
    team.publish();
    await box.ok("registry", "add", "team", team.url);
    await box.ok("install", "foo@^1.2");
    expect(await lockOf(box)).toContain("version: 1.4.0");
    const newer = await box.lam(["install", "team/foo@^2", "--as", "two"]);
    expect(newer.stderr).toMatch(/no version of team\/foo matches \^2[^]*available: 1\.4\.0/);
  });

  it("works with the last copy when the repository is gone", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const team = await TeamRepository.create(box);
    await team.release("foo", "1.0.0");
    await box.ok("registry", "add", "team", team.url);
    await box.ok("registry", "sync");
    await box.ok("search", "foo");
    const offline = await box.lam(["registry", "sync", "--offline"]);
    expect(offline).toMatchObject({ code: 6 });
    // The image is not known yet, but the asset is.
    const { stderr } = await box.lam(["install", "team/foo", "--offline"]);
    expect(stderr).toContain("cannot look up the image example/foo:1 while offline");
  });

  it("checks an address before it is written, and what uses a registry", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const yaml = await box.read("lam.yaml");
    const missing = await box.lam(["registry", "add", "team", "file:///nowhere/x.git"]);
    expect(missing.stderr).toContain("LAM_E_FETCH_FAILED");
    expect((await box.lam(["registry", "add", "Team", "@acme"])).code).toBe(2);
    expect((await box.lam(["registry", "add", "team", "what"])).code).toBe(3);
    expect(await box.read("lam.yaml")).toBe(yaml);

    const team = await TeamRepository.create(box);
    await team.release("foo", "1.0.0");
    await box.ok("registry", "add", "team", team.url);
    await box.ok("install", "team/foo");
    const used = await box.lam(["registry", "remove", "team"]);
    expect(used.stderr).toContain("still used in lam.yaml by foo");
    await box.ok("uninstall", "foo");
    await box.ok("registry", "remove", "team");
    expect(await box.read("lam.yaml")).not.toContain("registries");
  });
});

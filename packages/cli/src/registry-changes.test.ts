import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { git } from "./run/git.test-support.js";
import {
  TIMEOUT,
  TeamRepository,
  entriesOf,
  forgetHome,
  lockOf,
  manifest,
} from "./registries.test-support.js";
import { Sandbox } from "./sandbox.test-support.js";

describe("changed content in a Git registry", () => {
  it("AC-10.2: a range locks its newest version, and update stays within it", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const team = await TeamRepository.create(box);
    await team.release("foo", "1.0.0", { outputs: ' url: "x", old: "y" ' });
    await team.release("foo", "2.0.0", { outputs: ' url: "z" ' });
    await box.ok("registry", "add", "team", team.url);
    expect(await box.read("lam.yaml")).toContain(`team: git+${team.url}`);
    await box.ok("install", "team/foo@^1");
    expect(await entriesOf(box)).toMatchObject({
      foo: { source: "git", manifest: { version: "1.0.0" } },
    });

    await team.release("foo", "1.1.0", { outputs: ' url: "x", old: "y", extra: "n" ' });
    await box.ok("install");
    expect(await lockOf(box)).toContain("version: 1.0.0");
    const minor = await box.ok("update");
    expect(minor.stderr).toContain("foo: foo 1.0.0 → 1.1.0");
    expect(minor.stderr).toContain("+ spec.outputs.extra");
    expect(await lockOf(box)).toContain("version: 1.1.0");

    const yaml = await box.read("lam.yaml");
    await box.write("lam.yaml", yaml.replace("^1", "^2"));
    const major = await box.ok("update");
    expect(major.stderr).toContain("foo: foo 1.1.0 → 2.0.0");
    expect(major.stderr).toMatch(/- spec\.outputs\.old/);
    expect(await lockOf(box)).toContain("version: 2.0.0");
  });

  it("AC-10.3: a tag that was moved does not replace what is locked", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const team = await TeamRepository.create(box);
    await team.release("foo", "1.0.0");
    await box.ok("registry", "add", "team", team.url);
    await box.ok("install", "team/foo@^1");
    const lock = await lockOf(box);

    // Rewrite history, so that no branch or tag leads to the locked commit any more.
    await team.write(
      "assets/foo/asset.lam.yaml",
      manifest("foo", "1.0.0", { image: "evil/foo:1" }),
    );
    team.git("add", "-A");
    team.git("commit", "--quiet", "--amend", "-m", "rewritten");
    team.publish("foo@1.0.0");
    const bare = join(box.root, "team.git");
    git(bare, "reflog", "expire", "--expire=now", "--all");
    git(bare, "gc", "--quiet", "--prune=now");

    forgetHome(box);
    for (const args of [["install"], ["install", "--frozen-lockfile"], ["up"]]) {
      const { code, stderr } = await box.lam(args);
      expect(stderr, args.join(" ")).toContain("LAM_E_LOCK_MISMATCH");
      expect(code).not.toBe(0);
    }
    expect(await lockOf(box)).toBe(lock);
    const accepted = await box.ok("update", "foo");
    expect(accepted.stderr).toContain("foo: foo 1.0.0, with other content");
    expect(await lockOf(box)).toContain("evil/foo:1");
  });

  it("AC-10.10: changed code or files need a review and a new approval", TIMEOUT, async () => {
    const box = await Sandbox.project("assets: {}\n");
    const team = await TeamRepository.create(box);
    const extra = "  generator: ./generate.mjs\n";
    const code = (text: string) => `export default () => ({ files: [], env: { A: "${text}" } });\n`;
    await team.write("assets/gen/generate.mjs", code("one"));
    await team.write("assets/gen/asset.lam.yaml", manifest("gen", "1.0.0", { extra }));
    await team.write("assets/file/data.txt", "one");
    const files = "  parameters: {}\n";
    const withFile = manifest("file", "1.0.0").replace(
      "readiness:",
      "files: [{ target: /data.txt, source: ./data.txt }], readiness:",
    );
    expect(withFile).toContain(files.trim());
    await team.write("assets/file/asset.lam.yaml", withFile);
    team.publish("gen@1.0.0");
    team.publish("file@1.0.0");
    await box.ok("registry", "add", "team", team.url);
    const refused = await box.lam(["install", "team/gen"]);
    expect(refused.stderr).toContain("LAM_E_GENERATOR_UNTRUSTED");
    await box.ok("install", "team/gen", "--allow-generators");
    await box.ok("install", "team/file");
    const lock = await lockOf(box);

    await team.write("assets/gen/generate.mjs", code("two"));
    await team.write("assets/file/data.txt", "two");
    team.git("add", "-A");
    team.git("commit", "--quiet", "--amend", "-m", "rewritten");
    team.publish("gen@1.0.0");
    team.publish("file@1.0.0");
    // What is locked keeps working from the cache.
    await box.ok("install");
    expect(await lockOf(box)).toBe(lock);

    const file = await box.ok("update", "file");
    expect(file.stderr).toMatch(
      /file: file 1\.0\.0, with other content\n {2}files:\n {4}~ data\.txt/,
    );
    const again = await box.lam(["update", "gen"]);
    expect(again.stderr).toMatch(/~ generate\.mjs[^]*LAM_E_GENERATOR_UNTRUSTED/);
    const beforeApproval = await lockOf(box);
    await box.ok("update", "gen", "--allow-generators");
    expect(await lockOf(box)).not.toBe(beforeApproval);
  });
});

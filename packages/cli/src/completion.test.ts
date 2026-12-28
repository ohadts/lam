import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { COMPLETION_SHELLS } from "./commands/completion.js";
import { Sandbox } from "./sandbox.test-support.js";

const project = () =>
  Sandbox.project(
    "assets: { db: { use: postgres }, cache: { use: redis }, crm: { use: ./x.lam.yaml } }\nprofiles: { minimal: [db] }\n",
  );
const complete = async (box: Sandbox, before: string, current = ""): Promise<string[]> => {
  const { stdout } = await box.ok("__complete", `--before=${before}`, `--current=${current}`);
  return stdout.split("\n").filter(Boolean);
};

describe("lamctl completion", () => {
  it("AC-11.4: prints a script for each shell", async () => {
    const box = await Sandbox.create();
    expect(COMPLETION_SHELLS).toEqual(["bash", "zsh", "fish", "pwsh"]);
    for (const shell of COMPLETION_SHELLS) {
      const { stdout } = await box.ok("completion", shell);
      expect(stdout).toContain("lamctl __complete");
    }
    expect((await box.lam(["completion", "tcsh"])).stderr).toContain("bash, zsh, fish, pwsh");
  });

  it("knows commands, options, instances, profiles and assets", async () => {
    const box = await project();
    expect(await complete(box, "", "sta")).toEqual(["status"]);
    expect(await complete(box, "", "")).not.toContain("__complete");
    expect(await complete(box, "up", "c")).toEqual(["cache", "crm"]);
    expect(await complete(box, "up db")).toContain("cache");
    expect(await complete(box, "mock", "re")).toEqual(["record", "replay", "requests"]);
    expect(await complete(box, "mock record")).toContain("crm");
    expect(await complete(box, "up --profile")).toEqual(["minimal"]);
    expect(await complete(box, "--profile minimal up", "d")).toEqual(["db"]);
    expect(await complete(box, "up", "--re")).toEqual(["--recreate"]);
    expect(await complete(box, "up", "--pro")).toEqual(["--profile"]);
    expect(await complete(box, "install", "post")).toEqual(["postgres"]);
    expect(await complete(box, "env --format", "spring")).toEqual([
      "spring-properties",
      "spring-yaml",
    ]);
    expect(await complete(box, "completion", "p")).toEqual(["pwsh"]);
    expect(await complete(box, "exec db --", "l")).toEqual([]);
    expect(await complete(box, "snapshot db")).toEqual([]);
    expect(box.runtime.calls).toEqual([]);
  });

  it("works while lam.yaml is broken or missing", async () => {
    const box = await project();
    await box.write("lam.yaml", "assets: { db: { use: postgres }, x");
    expect(await complete(box, "up")).toEqual([]);
    expect(await complete(await Sandbox.create(), "", "ver")).toEqual(["version"]);
  });

  it("AC-11.4: bash completes the instances of lam.yaml", async ({ skip }) => {
    const box = await project();
    const { stdout: script } = await box.ok("completion", "bash");
    const answer = (await complete(box, "up", "c")).join("\n");
    // Stands for the program, and shows what it was asked.
    const test = `lamctl() { [ "$1 $2 $3" = "__complete --before=up --current=c" ] && printf '%s\\n' "${answer}"; }
${script}
COMP_WORDS=(lamctl up c); COMP_CWORD=2; _lamctl_complete; echo "\${COMPREPLY[*]}"; complete -p lamctl`;
    let output: string;
    try {
      output = execFileSync("bash", ["--noprofile", "--norc"], { input: test, encoding: "utf8" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return skip("bash is not installed");
    }
    expect(output).toMatch(/^cache[ \n]crm\n/);
    expect(output).toContain("-F _lamctl_complete lamctl");
  });
});

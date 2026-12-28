import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { LamError, isProcessRunning, renderEnv } from "@lam/core";
import { execa } from "execa";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { type ForwardedSignal, forwardSignal, killTree, runChild } from "./child.js";

const windows = process.platform === "win32";

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "lam-child-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

async function until<Value>(look: () => Promise<Value | undefined>): Promise<Value> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const found = await look().catch(() => undefined);
    if (found !== undefined && found !== "") return found;
    await sleep(20);
  }
  throw new Error("it did not happen");
}

const base = {
  cwd: process.cwd(),
  env: process.env as Record<string, string>,
  platform: process.platform,
  interactive: false,
  intercept: () => () => undefined,
  stdio: "ignore",
} as const;

describe("runChild", () => {
  it("reports a program that does not exist", async () => {
    const result = runChild({ ...base, command: "no-such-program-lam", args: [] });
    // Windows needs cmd.exe to find out, which prints the reason itself.
    if (windows) expect(await result).not.toBe(0);
    else await expect(result).rejects.toBeInstanceOf(LamError);
  });

  it.runIf(windows)("passes arguments through .cmd files unchanged", async () => {
    const dir = await tempDir();
    const script =
      "require('fs').writeFileSync('args.json', JSON.stringify(process.argv.slice(2)))";
    await writeFile(join(dir, "main.cjs"), script);
    await writeFile(join(dir, "tool.cmd"), `@"${process.execPath}" "%~dp0main.cjs" %*\r\n`);
    const args = ["a b", "x&echo hacked", "%PATH%", 'say "hi"', "^!|<>"];
    expect(await runChild({ ...base, cwd: dir, command: ".\\tool.cmd", args })).toBe(0);
    expect(JSON.parse(await readFile(join(dir, "args.json"), "utf8"))).toEqual(args);
  });

  it.skipIf(windows)(
    "AC-04.5: the program handles a signal and decides the exit code",
    async () => {
      const dir = await tempDir();
      const script = `process.on("SIGINT", () => process.exit(42));
      require("fs").writeFileSync("ready", "1"); setInterval(() => {}, 1000);`;
      let handler: ((signal: ForwardedSignal) => void) | undefined;
      const running = runChild({
        ...base,
        cwd: dir,
        command: process.execPath,
        args: ["-e", script],
        intercept: (given) => {
          handler = given;
          return () => (handler = undefined);
        },
      });
      await until(() => readFile(join(dir, "ready"), "utf8"));
      handler!("SIGINT");
      expect(await running).toBe(42);
      expect(handler).toBeUndefined();
    },
  );

  it.skipIf(windows)("returns 128 plus the signal that ended the program", async () => {
    const args = ["-e", "process.kill(process.pid, 'SIGTERM'); setTimeout(() => {}, 5000)"];
    expect(await runChild({ ...base, command: process.execPath, args })).toBe(143);
  });
});

describe("AC-04.5: forwardSignal", () => {
  const send = (platform: NodeJS.Platform, signal: ForwardedSignal, interactive: boolean) => {
    const child = { pid: 4711, kill: vi.fn(() => true) };
    const kill = vi.fn();
    forwardSignal({ signal, platform, interactive, child, killTree: kill });
    return { sent: child.kill.mock.calls.flat(), killed: kill.mock.calls.flat() };
  };

  it("leaves Ctrl-C to the terminal, which reaches the program by itself", () => {
    for (const platform of ["linux", "darwin", "win32"] as const) {
      expect(send(platform, "SIGINT", true)).toEqual({ sent: [], killed: [] });
    }
  });

  it("forwards everything else, on Windows by ending the process tree", () => {
    expect(send("linux", "SIGINT", false)).toEqual({ sent: ["SIGINT"], killed: [] });
    expect(send("darwin", "SIGTERM", true)).toEqual({ sent: ["SIGTERM"], killed: [] });
    expect(send("win32", "SIGINT", false)).toEqual({ sent: [], killed: [4711] });
    expect(send("win32", "SIGTERM", true)).toEqual({ sent: [], killed: [4711] });
  });

  it.runIf(windows)("taskkill ends what the program started as well", async () => {
    const dir = await tempDir();
    const script = `const child = require("child_process").spawn(process.execPath,
      ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
      require("fs").writeFileSync("pid", String(child.pid)); setInterval(() => {}, 1000);`;
    const parent = spawn(process.execPath, ["-e", script], { cwd: dir, stdio: "ignore" });
    const grandchild = Number(await until(() => readFile(join(dir, "pid"), "utf8")));
    expect(isProcessRunning(grandchild)).toBe(true);
    killTree(parent.pid!);
    // They end one after the other. Waiting fails when one of them never does.
    for (const pid of [grandchild, parent.pid!]) {
      await until(() => Promise.resolve(isProcessRunning(pid) ? undefined : true));
    }
  });
});

/** On Windows, PowerShell finds the bash of WSL first, which is another computer in this respect. */
async function findBash(): Promise<string> {
  if (!windows) return "bash";
  const { stdout } = await execa("git", ["--exec-path"], { reject: false });
  return stdout ? resolve(stdout, "../../../bin/bash.exe") : "bash";
}

describe("AC-04.1: real shells read the shell format", () => {
  const values = {
    A: `it's "$5" \\`,
    B: "one\ntwo `$x",
    C: " a #b=c ",
    D: "ż ‘typographic’ “too”\nand “more”",
    E: "",
  };
  const print = `console.log(JSON.stringify(["A","B","C","D","E"].map((n) => process.env[n] ?? "")))`;
  const shells = {
    bash: (text: string) => ["bash", ["-c", `eval "$LAM_TEXT"; node -e '${print}'`], text],
    zsh: (text: string) => ["zsh", ["-c", `eval "$LAM_TEXT"; node -e '${print}'`], text],
    fish: (text: string) => ["fish", ["-c", `echo $LAM_TEXT | source; node -e '${print}'`], text],
    // Like `lamctl env | Invoke-Expression`, which gets one line at a time.
    pwsh: (text: string) => [
      windows ? "powershell" : "pwsh",
      [
        "-NoProfile",
        "-Command",
        `$env:LAM_TEXT -split "\\n" | Where-Object { $_ } | Invoke-Expression; node print.cjs`,
      ],
      text,
    ],
  } as const;

  for (const shell of ["bash", "zsh", "fish", "pwsh"] as const) {
    it(
      shell,
      async (context) => {
        const dir = await tempDir();
        await writeFile(join(dir, "print.cjs"), print);
        const [command, args, text] = shells[shell](renderEnv("shell", values, { shell })) as [
          string,
          string[],
          string,
        ];
        const result = await execa(shell === "bash" ? await findBash() : command, args, {
          cwd: dir,
          env: { LAM_TEXT: text },
          reject: false,
          timeout: 20_000,
        });
        if (result.code === "ENOENT" || /not recognized|not found/i.test(result.stderr)) {
          return context.skip(`${command} is not installed`);
        }
        expect(JSON.parse(result.stdout)).toEqual(Object.values(values));
      },
      30_000,
    );
  }
});

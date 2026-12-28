import { execFileSync } from "node:child_process";

/** Run git in a folder and return what it prints. */
export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });

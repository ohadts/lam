import { execFile } from "node:child_process";

/** Exit code of a read-only git command, or undefined when git cannot answer. */
function git(cwd: string, ...args: string[]): Promise<number | undefined> {
  // File system monitors are programs that a repository can configure.
  const all = ["-c", "core.fsmonitor=false", "--literal-pathspecs", ...args];
  return new Promise((resolve) => {
    const child = execFile("git", all, { cwd, windowsHide: true, timeout: 10_000 }, () => {
      const { exitCode } = child;
      // 128 means that this is no repository.
      resolve(exitCode === 0 || exitCode === 1 ? exitCode : undefined);
    });
  });
}

/** Whether git has a file under version control. False without git or a repository. */
export async function isTracked(dir: string, path: string): Promise<boolean> {
  return (await git(dir, "ls-files", "--error-unmatch", "--", path)) === 0;
}

/** Whether git ignores a path. Undefined without git or a repository. */
export async function isIgnored(dir: string, path: string): Promise<boolean | undefined> {
  const code = await git(dir, "check-ignore", "--quiet", "--no-index", "--", path);
  return code === undefined ? undefined : code === 0;
}

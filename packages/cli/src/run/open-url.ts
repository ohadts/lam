import { spawn } from "node:child_process";

/** Command that opens a URL in the default browser. */
export function openCommand(platform: NodeJS.Platform, url: string): [string, string[]] {
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return [platform === "darwin" ? "open" : "xdg-open", [url]];
}

/** Resolves to false when there is no browser to open. */
export function openUrl(platform: NodeJS.Platform, url: string): Promise<boolean> {
  const [command, args] = openCommand(platform, url);
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}
